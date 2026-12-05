#!/usr/bin/env node
/**
 * connect 8.1 机器评审 · 产出复跑与确定性校验（2026-12-05）。
 *
 * 11-27 的 24 样本为 draft-only 未落库，产出不可恢复；本脚本沿用六类×4 变体与标题复跑固定输入，
 * 收集 route_draft 产出供 rubric v1 模型评审（ scores 由评审模型另行写入，见报告）。
 * 确定性校验：禁语（已掌握/已达标/已达成）、结构（课节数/时长）、来源 URL 可达性（HEAD）。
 *
 * 用法：LIGHTTICK_API_BASE=http://127.0.0.1:3102 node scripts/lighttick-a3-machine-review.mjs
 * 证据：LIGHTTICK_A3_REVIEW_EVIDENCE 目录（samples.json + deterministic.md）。
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const base = (process.env.LIGHTTICK_API_BASE ?? "http://127.0.0.1:3102").replace(/\/$/, "");
const account = process.env.LIGHTTICK_DEV_ACCOUNT ?? "alice@example.com";
const password = process.env.LIGHTTICK_DEV_PASSWORD ?? "Password1234";
const evidenceDir = process.env.LIGHTTICK_A3_REVIEW_EVIDENCE ?? "/tmp/lighttick-a3-review";
mkdirSync(evidenceDir, { recursive: true });

// 六类 × 4 变体（基础不同 / 时间不足 / 有材料 / 已有安排），标题沿用 11-27 报告。
const CATEGORIES = [
  ["演讲", ["部门季度汇报演讲", "线上产品 Demo 讲解", "婚礼致辞", "已有讲稿的复盘演讲"]],
  ["认知与学习科学", ["理解间隔重复", "读懂元认知偏差", "建立自己的学习复盘法", "理解刻意练习"]],
  ["医疗知识", ["看懂体检报告关键指标", "高血压用药常识", "术后康复沟通", "慢性病饮食管理"]],
  ["结构化思维", ["结构化表达", "问题拆解", "决策复盘", "写出可执行方案"]],
  ["六级阅读", ["六级阅读快速定位", "六级阅读推断题", "六级长难句拆解", "六级真题限时训练"]],
  ["办公写作", ["办公写作课程", "办公写作课程（短）", "办公写作课程（中）", "办公写作课程（长）"]],
];
const VARIANTS = [
  { level: "零基础，先按入门准备", minutes: 20, lesson_count: 6, note: "基础不同" },
  { level: "有一点基础", minutes: 10, lesson_count: 4, note: "时间不足" },
  { level: "暂不确定，学习中核对", minutes: 15, lesson_count: 8, note: "有材料" },
  { level: "已有相关安排，需衔接", minutes: 12, lesson_count: 5, note: "已有安排" },
];

async function api(path, { method = "GET", body, token, key } = {}) {
  const res = await fetch(`${base}/api/v1/lighttick/${path}`, {
    method,
    headers: { "content-type": "application/json", "x-app-id": "lighttick", ...(token ? { authorization: `Bearer ${token}` } : {}), ...(key ? { "idempotency-key": key } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}

const login = await fetch(`${base}/api/v1/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ appId: "lighttick", account, password }) }).then(r => r.json());
const token = login?.data?.accessToken;
if (!token) { console.error("登录失败", login); process.exit(2); }

const inputs = [];
let n = 0;
for (const [cat, titles] of CATEGORIES) {
  titles.forEach((title, i) => {
    n += 1;
    const v = VARIANTS[i];
    inputs.push({
      no: n, category: cat, title, variant: v.note,
      brief: { goal: title, level: v.level, title, pacing: "self_paced", minutes: v.minutes, lesson_count: v.lesson_count },
    });
  });
}

async function runOne(input) {
  const routeId = `plan-a3review-${input.no}-${Date.now()}`;
  const created = await api("learning/work", { method: "POST", token, key: `a3review-${input.no}-${Date.now()}`, body: { kind: "route_draft", route_id: routeId, base_revision: 0, brief: input.brief } });
  const work = created.body?.data;
  if (!work?.id) return { ...input, status: "create_failed", detail: created.body };
  for (let i = 0; i < 60; i++) {
    await new Promise(r => setTimeout(r, 2000));
    const got = await api(`learning/work/${work.id}`, { token });
    const w = got.body?.data;
    if (w?.status === "succeeded" || w?.status === "failed") return { ...input, status: w.status, output: w.output, error_code: w.error_code };
  }
  return { ...input, status: "timeout" };
}

// 并发 4。
const results = [];
for (let i = 0; i < inputs.length; i += 4) {
  const batch = await Promise.all(inputs.slice(i, i + 4).map(runOne));
  results.push(...batch);
  console.log(`progress ${results.length}/${inputs.length}`);
}

const MASTERY = /已掌握|已达标|已达成/;
async function reachable(url) {
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 8000);
    const res = await fetch(url, { method: "HEAD", signal: ctrl.signal, redirect: "follow" });
    clearTimeout(t);
    return res.status < 400;
  } catch { return false; }
}

const deterministic = [];
for (const r of results) {
  const text = JSON.stringify(r.output ?? {});
  const lessons = r.output?.document?.lessons ?? r.output?.lessons ?? [];
  const urls = [...new Set((text.match(/https?:\/\/[^\s"')\]]+/g) ?? []))];
  const urlChecks = [];
  for (const u of urls.slice(0, 6)) urlChecks.push({ url: u, reachable: await reachable(u) });
  deterministic.push({
    no: r.no, category: r.category, title: r.title, status: r.status,
    lesson_count: Array.isArray(lessons) ? lessons.length : null,
    mastery_claim: MASTERY.test(text),
    urls: urlChecks,
  });
}

writeFileSync(join(evidenceDir, "samples.json"), JSON.stringify({ base, run_at: new Date().toISOString(), results, deterministic }, null, 2));
let md = `# A3 24 样本复跑确定性校验（8.1，${new Date().toISOString().slice(0, 10)}）\n\n`;
md += `成功 ${results.filter(r => r.status === "succeeded").length}/24。\n\n`;
md += "| # | 类别 | 标题 | 状态 | 课节数 | 禁语命中 | URL 可达 |\n|---|---|---|---|---|---|---|\n";
for (const d of deterministic) {
  const urls = d.urls.length ? d.urls.map(u => `${u.reachable ? "✓" : "✗"}`).join("") : "—";
  md += `| ${d.no} | ${d.category} | ${d.title} | ${d.status} | ${d.lesson_count ?? "—"} | ${d.mastery_claim ? "命中" : "0"} | ${urls} |\n`;
}
writeFileSync(join(evidenceDir, "deterministic.md"), md);
console.log(md);