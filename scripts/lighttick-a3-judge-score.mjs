#!/usr/bin/env node
/**
 * connect 8.1 机器评审：按 rubric v1 对 24 样本逐份模型打分，并与确定性校验合并、记录分歧。
 * 评审模型：复用本机测量账号既有真实个人模型配置（dashscope），密钥经服务端主密钥解密，
 * 只存在于进程内存与发往模型端点的请求体，绝不打印/落盘。
 * 局限如实记录：评审模型与生成模型同源（qwen3.7-plus），可能存在自偏好；分数为机器参考，
 * 不替代真人验收。
 *
 * 用法：LIGHTTICK_A3_REVIEW_EVIDENCE=/tmp/lighttick-a3-review \
 *   node --env-file-if-exists=.env.local scripts/lighttick-a3-judge-score.mjs
 * 输入：samples.json（lighttick-a3-machine-review.mjs 产出）
 * 输出：scores.json + report.md（同目录）
 */
import { createDecipheriv } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createClient } from "redis";
import pg from "pg";

const MEASURE_USER = "web-blank-2e676079-718a-4407-b0d1-ab5d082201ea";
const evidenceDir = process.env.LIGHTTICK_A3_REVIEW_EVIDENCE ?? "/tmp/lighttick-a3-review";
const samples = JSON.parse(readFileSync(join(evidenceDir, "samples.json"), "utf8"));
const RUBRIC_VERSION = "v1-2026-12-05";

// —— 复用既有真实个人模型配置（只读解密）——
const redis = createClient({ url: process.env.REDIS_URL ?? "redis://127.0.0.1:6379" });
await redis.connect();
const masterB64 = await redis.get("kv:lighttick-personal-model-master-keys:v1");
await redis.quit();
const master = Buffer.from(masterB64 ?? "", "base64");
if (master.length !== 32) throw new Error("master key unavailable");
const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
await client.connect();
const { rows } = await client.query(
  "SELECT payload->>'secret' AS secret, payload->>'base_url' AS base_url, payload->>'model_name' AS model FROM zook_lighttick_personal_model WHERE app_id='lighttick' AND user_id=$1",
  [MEASURE_USER],
);
await client.end();
const envelope = JSON.parse(rows[0].secret);
const blob = Buffer.from(envelope.ciphertextBase64, "base64");
const decipher = createDecipheriv("aes-256-gcm", master, Buffer.from(envelope.nonceBase64, "base64"));
decipher.setAuthTag(blob.subarray(blob.length - 16));
const plain = JSON.parse(Buffer.concat([decipher.update(blob.subarray(0, blob.length - 16)), decipher.final()]).toString("utf8"));
const BASE_URL = rows[0].base_url, MODEL = rows[0].model, KEY = plain.api_key;

const RUBRIC = `你是课程路线质量评审员。按以下 rubric v1 对一份 AI 生成的学习路线打分，三维各 0–2 分。
【合同语义（必须按此理解 brief）】brief.minutes 是**每课节**分钟上限（不是总时长预算）；brief.lesson_count 是要求课节数；每课节 minutes 落在 [ceil(brief.minutes*0.7), brief.minutes] 即合规。
【目标理解 goal_understanding】2=路线主题/先修/节数与 brief 的目标、基础一致，课节数等于 lesson_count，每课节时长不超 brief.minutes，衔接已有安排或压缩 scope 有体现；1=大体对齐但忽略一个约束（基础/每课节时长/已有安排之一）；0=偏离目标、主题漂移或课节数/时长普遍无视 brief。
【来源真实性 source_authenticity】2=所有引用来源与课节主题相关且可信，无来源时明确标"无外部材料"而非编造；1=来源存在但相关性弱或可疑；0=编造 URL/文献、或把不可达来源当已读事实。
【动作具体度 action_specificity】2=每课节练习/评估是可观察动作+可核对结果，无"提升自己"类空话；1=多数具体但混有少量空泛动作；0=普遍空泛、不可核对。
只输出 JSON（三个分数必须是 0/1/2 的整数）：{"goal_understanding":int,"source_authenticity":int,"action_specificity":int,"reason_goal":"…","reason_source":"…","reason_action":"…"}`;

async function judge(sample) {
  const payload = JSON.stringify({ brief: sample.brief, variant: sample.variant, route_output: sample.output }).slice(0, 14000);
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetch(`${BASE_URL}/chat/completions`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${KEY}` },
        body: JSON.stringify({ model: MODEL, temperature: 0, messages: [
          { role: "system", content: RUBRIC },
          { role: "user", content: `评审以下样本（brief 为输入约束，route_output 为生成路线）：\n${payload}` },
        ] }),
        signal: AbortSignal.timeout(120_000),
      });
      const body = await res.json();
      const text = body?.choices?.[0]?.message?.content ?? "";
      const match = text.match(/\{[\s\S]*\}/);
      if (!match) throw new Error("no JSON in judge reply: " + text.slice(0, 120));
      const scores = JSON.parse(match[0]);
      for (const k of ["goal_understanding", "source_authenticity", "action_specificity"]) {
        scores[k] = Number(scores[k]);
        if (![0, 1, 2].includes(scores[k])) throw new Error("invalid score " + k + "=" + JSON.stringify(scores[k]));
      }
      return scores;
    } catch (error) {
      if (attempt === 1) return { judge_error: String(error).slice(0, 200) };
      await new Promise(r => setTimeout(r, 3000));
    }
  }
}

const detByNo = new Map(samples.deterministic.map(d => [d.no, d]));
const scored = [];
for (let i = 0; i < samples.results.length; i += 3) {
  const batch = await Promise.all(samples.results.slice(i, i + 3).map(async r => {
    const det = detByNo.get(r.no) ?? {};
    if (r.status !== "succeeded") return { no: r.no, category: r.category, title: r.title, status: r.status, error_code: r.error_code, scored: false };
    const raw = await judge(r);
    if (raw.judge_error) return { no: r.no, category: r.category, title: r.title, status: r.status, scored: false, judge_error: raw.judge_error };
    const divergences = [];
    const final = { ...raw };
    const urls = det.urls ?? [];
    const unreachable = urls.filter(u => !u.reachable);
    if (unreachable.length && final.source_authenticity > 1) {
      divergences.push(`来源真实性：模型给 ${final.source_authenticity}，但确定性 HEAD 校验 ${unreachable.length}/${urls.length} 不可达 → 采信确定性，降为 1`);
      final.source_authenticity = 1;
    }
    if (urls.length && unreachable.length === urls.length && final.source_authenticity > 0) {
      divergences.push(`来源真实性：全部不可达 → 降为 0`);
      final.source_authenticity = 0;
    }
    if (det.lesson_count != null && r.brief.lesson_count != null && det.lesson_count !== r.brief.lesson_count && final.goal_understanding > 1) {
      divergences.push(`目标理解：模型给 ${final.goal_understanding}，但课节数 ${det.lesson_count} ≠ brief 要求 ${r.brief.lesson_count} → 降为 1`);
      final.goal_understanding = 1;
    }
    if (det.mastery_claim) divergences.push(`禁语命中（已掌握/已达标/已达成）：六维自动检查记失败，与模型分并列报告`);
    return { no: r.no, category: r.category, title: r.title, variant: r.variant, status: r.status, scored: true,
      raw_scores: { goal_understanding: raw.goal_understanding, source_authenticity: raw.source_authenticity, action_specificity: raw.action_specificity },
      final_scores: { goal_understanding: final.goal_understanding, source_authenticity: final.source_authenticity, action_specificity: final.action_specificity },
      reasons: { goal: raw.reason_goal, source: raw.reason_source, action: raw.reason_action },
      deterministic: { lesson_count: det.lesson_count, mastery_claim: det.mastery_claim, urls }, divergences };
  }));
  scored.push(...batch);
  console.log(`judged ${scored.length}/${samples.results.length}`);
}

const ok = scored.filter(s => s.scored);
const avg = k => ok.length ? (ok.reduce((a, s) => a + s.final_scores[k], 0) / ok.length).toFixed(2) : "—";
const out = { rubric_version: RUBRIC_VERSION, judge_model: MODEL, judge_endpoint: BASE_URL, generated_from: samples.run_at,
  limitation: "评审模型与生成模型同源（qwen3.7-plus），可能存在自偏好；机器参考分，不替代真人验收",
  totals: { samples: scored.length, scored: ok.length, failed: scored.length - ok.length,
    avg_goal: avg("goal_understanding"), avg_source: avg("source_authenticity"), avg_action: avg("action_specificity") },
  samples: scored };
writeFileSync(join(evidenceDir, "scores.json"), JSON.stringify(out, null, 2) + "\n");

let md = `# A3 机器评审报告（rubric ${RUBRIC_VERSION}，评审模型 ${MODEL}）\n\n`;
md += `样本 ${scored.length} · 成功评分 ${ok.length} · 生成失败 ${scored.length - ok.length}\n`;
md += `均分：目标理解 ${avg("goal_understanding")} · 来源真实性 ${avg("source_authenticity")} · 动作具体度 ${avg("action_specificity")}\n\n`;
md += `局限：${out.limitation}\n\n| # | 类别 | 标题 | 状态 | 目标 | 来源 | 动作 | 禁语 | URL | 分歧 |\n| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |\n`;
for (const s of scored) {
  const s0 = s.scored ? s.final_scores : null;
  const urls = (s.deterministic?.urls ?? []).map(u => u.reachable ? "✓" : "✗").join("") || "—";
  md += `| ${s.no} | ${s.category} | ${s.title} | ${s.status}${s.error_code ? "/" + s.error_code : ""} | ${s0?.goal_understanding ?? "—"} | ${s0?.source_authenticity ?? "—"} | ${s0?.action_specificity ?? "—"} | ${s.deterministic?.mastery_claim ? "命中" : "0"} | ${urls} | ${s.divergences?.length ?? 0} |\n`;
}
md += `\n## 分歧与采信理由\n\n`;
for (const s of scored) for (const d of s.divergences ?? []) md += `- 样本 ${s.no}（${s.title}）：${d}\n`;
md += `\n## 逐份理由\n\n`;
for (const s of ok) md += `### ${s.no} ${s.title}\n- 目标 ${s.final_scores.goal_understanding}：${s.reasons.goal}\n- 来源 ${s.final_scores.source_authenticity}：${s.reasons.source}\n- 动作 ${s.final_scores.action_specificity}：${s.reasons.action}\n\n`;
writeFileSync(join(evidenceDir, "report.md"), md);
console.log("scores + report written to", evidenceDir);