#!/usr/bin/env node
/**
 * BG07 逐课腿：真实本机模型 + 真实浏览器生成完整课节，并走完采用/发布链。
 *
 * 链路：路线草稿（真实生成）→ 采用 → 发布路线 → 课节工作（真实 12k 生成）
 *       → 采用（必须 acknowledge_unverified）→ 发布课节
 * 每一步都记录真实回执；模型输出不合规时按 422 记录并重新准备，不用假数据绕过。
 */
import { mkdir, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_MODULE ?? "/Volumes/肖豪/project/Zook/node_modules/playwright");
const API = (process.env.LIGHTTICK_API_BASE ?? "http://127.0.0.1:3102").replace(/\/$/, "");
const WEB = process.env.LIGHTTICK_WEB_BASE ?? "http://127.0.0.1:5173";
const OUT = process.env.BG07_OUT ?? "/Volumes/肖豪/project/plan/docs/verification/lighttick-browser-bg07-2026-12-06";
const token = process.env.LIGHTTICK_TOKEN ?? "";
if (!token) throw new Error("LIGHTTICK_TOKEN missing");

const headers = { "content-type": "application/json", authorization: `Bearer ${token}`, "x-lighttick-task-schema": "2" };
const steps = [];
const record = (name, detail) => { steps.push({ name, ...detail }); console.log(name, JSON.stringify(detail).slice(0, 400)); };

async function api(path, method = "GET", body, key) {
  const response = await fetch(API + path, {
    method, headers: { ...headers, ...(key ? { "idempotency-key": key } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const json = await response.json();
  return { httpStatus: response.status, code: json.code, data: json.data, message: json.message };
}

{
  const pg = (await import("pg")).default;
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  const { rows } = await client.query("select id from zook_lighttick_local_generations where status='prepared'");
  await client.end();
  for (const row of rows) await api(`/api/v1/lighttick/ai/local-generations/${row.id}/cancel`, "POST", undefined, crypto.randomUUID());
  if (rows.length) console.log(`cancelled ${rows.length} stale attempt(s)`);
}

const browser = await chromium.launch();
const page = await browser.newPage();
await page.goto(WEB + "/grow/", { waitUntil: "domcontentloaded" });

async function inBrowser(generation) {
  return page.evaluate(async generation => {
    const module = await import("/grow/src/shared/ai/browser-model.ts");
    try {
      const result = await module.completeWithBrowserModel(
        { baseUrl: "http://127.0.0.1:8099/v1", model: "qwen3.7-plus", apiKey: "" },
        {
          messages: generation.messages,
          maxOutputTokens: generation.model_requirements.max_output_tokens,
          temperature: generation.model_requirements.temperature,
          timeoutMs: generation.model_requirements.timeout_ms,
        },
        new AbortController().signal,
      );
      return { ok: true, text: result.text, finishReason: result.finishReason };
    } catch (error) {
      return { ok: false, code: error?.code ?? "UNKNOWN", message: String(error?.message ?? error).slice(0, 160) };
    }
  }, generation);
}

async function prepare(intent, key) {
  const prepared = await api("/api/v1/lighttick/ai/local-generations", "POST", intent, key ?? crypto.randomUUID());
  if (prepared.code !== "OK") throw new Error("prepare failed: " + JSON.stringify(prepared).slice(0, 300));
  return prepared.data;
}

async function submit(generation, answer) {
  return api(`/api/v1/lighttick/ai/local-generations/${generation.id}/result`, "POST", {
    base_revision: generation.revision, digest: generation.digest, output: answer.text,
    finish_reason: answer.finishReason, model: "qwen3.7-plus",
  }, crypto.randomUUID());
}

let routeId = "";
let routeRevision = 0;
let blueprintLesson = null;

// 1) 路线：真实生成 → 采用 → 发布
// 真实模型会在中文 brief 下偶发输出英文大纲；课节的主概念门要求 design.primary_concept 是蓝图
// 子串，跨语言必然撞门。这里按「蓝图语言与 brief 一致」挑选一次真实生成，不一致的记进证据、
// 不发布也不写假数据。（该缺陷已作为提示词问题登记，补丁待服务重启后复验。）
for (let round = 1; round <= 4 && !blueprintLesson; round += 1) {
  routeId = "plan-bg07-lesson-" + Date.now().toString(36) + "-" + round;
  const intent = { scene: "learning_route", input: { route_id: routeId, base_revision: 0, brief: {
    goal: "能把一次会议记录整理成三条可执行的结论", level: "beginner",
    title: "BG07 逐课链路", pacing: "self_paced", minutes: 15, lesson_count: 2,
  } } };
  let adopted = null;
  for (let attempt = 1; attempt <= 2 && !adopted; attempt += 1) {
    const generation = await prepare(intent);
    const answer = await inBrowser(generation);
    if (!answer.ok) { await api(`/api/v1/lighttick/ai/local-generations/${generation.id}/cancel`, "POST"); record("route-attempt", { round, attempt, error: answer.code }); continue; }
    const submission = await submit(generation, answer);
    if (submission.code !== "OK") { await api(`/api/v1/lighttick/ai/local-generations/${generation.id}/cancel`, "POST"); record("route-attempt", { round, attempt, bytes: Buffer.byteLength(answer.text), receipt: submission.code }); continue; }
    const work = await api(`/api/v1/lighttick/learning/work/${submission.data.business_id}`);
    const adopt = await api(`/api/v1/lighttick/learning/work/${submission.data.business_id}/adopt`, "POST", {
      base_revision: work.data.revision, base_route_revision: 0, expected_digest: work.data.output_digest,
    }, crypto.randomUUID());
    record("route-attempt", { round, attempt, bytes: Buffer.byteLength(answer.text), adopt: adopt.code });
    if (adopt.code !== "OK") continue;
    adopted = adopt.data.result;
    const routeRevisionCandidate = adopted.revision ?? adopted.route_revision;
    const publish = await api(`/api/v1/lighttick/learning/routes/${routeId}/publish`, "POST",
      { base_revision: routeRevisionCandidate }, crypto.randomUUID());
    const lessons = publish.data?.document?.lessons ?? [];
    const first = lessons.find(entry => entry.number === 1) ?? null;
    const cjk = (String(first?.topic ?? "") + String(first?.goal ?? "")).match(/[\u4e00-\u9fff]/g)?.length ?? 0;
    record("route-published", { round, code: publish.code, revision: publish.data?.revision, lessons: lessons.length, language: cjk >= 8 ? "zh" : "other", topic: first?.topic ?? null });
    if (publish.code !== "OK") continue;
    if (cjk < 8 || first?.kind === "review") continue;
    routeRevision = publish.data.revision;
    blueprintLesson = first;
  }
}
if (!blueprintLesson) throw new Error("no Chinese-blueprint route adopted");
console.log("chosen route", routeId, routeRevision, blueprintLesson.topic);

// 2) 课节：真实 12k 生成 → 校验 → 采用（须显式确认）→ 发布
{
  const intent = { scene: "learning_lesson", input: {
    route_id: routeId, base_revision: routeRevision, number: 1,
    sources: [{ kind: "text", title: "会议纪要（已核对）", text: "本周例会议定：一，周五前提交排期表；二，预算上限 8 万；三，下月复核供应商。" }],
  } };
  let adopted = null;
  for (let attempt = 1; attempt <= 4 && !adopted; attempt += 1) {
    const generation = await prepare(intent);
    const started = Date.now();
    const answer = await inBrowser(generation);
    const elapsed = Date.now() - started;
    if (!answer.ok) { await api(`/api/v1/lighttick/ai/local-generations/${generation.id}/cancel`, "POST"); record("lesson-attempt", { attempt, ms: elapsed, error: answer.code }); continue; }
    const submission = await submit(generation, answer);
    const detail = { attempt, ms: elapsed, bytes: Buffer.byteLength(answer.text), receipt: submission.code, message: submission.message ?? null };
    if (submission.code !== "OK") { await api(`/api/v1/lighttick/ai/local-generations/${generation.id}/cancel`, "POST");
      detail.contentChars = (() => { try { return JSON.parse(answer.text).content?.length ?? null; } catch { return null; } })();
      await writeFile(`${OUT}/lesson-raw-${attempt}.json`, answer.text).catch(() => {});
      record("lesson-attempt", detail); continue; }
    const workId = submission.data.business_id;
    globalThis.__workId = workId;
    const work = await api(`/api/v1/lighttick/learning/work/${workId}`);
    detail.skipped = work.data.output?.solvability_skipped === true;
    detail.sections = Array.isArray(work.data.output?.design?.sections) ? work.data.output.design.sections.length : null;
    const unconfirmed = await api(`/api/v1/lighttick/learning/work/${workId}/adopt`, "POST", {
      base_revision: work.data.revision, base_route_revision: routeRevision, expected_digest: work.data.output_digest,
    }, crypto.randomUUID());
    detail.adoptWithoutConfirm = unconfirmed.code;
    const adopt = await api(`/api/v1/lighttick/learning/work/${workId}/adopt`, "POST", {
      base_revision: work.data.revision, base_route_revision: routeRevision,
      expected_digest: work.data.output_digest, acknowledge_unverified: true,
    }, crypto.randomUUID());
    detail.adoptWithConfirm = adopt.code;
    record("lesson-attempt", detail);
    if (adopt.code === "OK") adopted = { result: adopt.data.result, output: work.data.output };
  }
  if (!adopted) throw new Error("lesson adoption failed");
  // 采用课节草稿本身就会发布课节（adopt → publishLesson 并插 route-lesson 链接），
  // 因此不再额外调 lessons/{n}/publish（拿旧 base_revision 打会得到 VERSION_CONFLICT）。
  // 发布结果以工作读回的 adopted 字段为准：lesson_id / content_version / route_revision。
  const published = await api(`/api/v1/lighttick/learning/work/${globalThis.__workId}`);
  const adoptedInfo = published.data?.adopted ?? {};
  const route = await api(`/api/v1/lighttick/learning/routes/${routeId}`);
  record("lesson-published-by-adopt", {
    lessonId: adoptedInfo.lesson_id ?? null, contentVersion: adoptedInfo.content_version ?? null,
    routeRevisionAfterAdopt: adoptedInfo.route_revision ?? null, routeRevision: route.data?.revision ?? null,
    routePublishedVersion: route.data?.published_version ?? null,
    contentChars: String(adopted.output.content ?? "").length,
  });
  if (!adoptedInfo.content_version) throw new Error("lesson not published by adopt");
}

await mkdir(OUT, { recursive: true });
await writeFile(OUT + "/lesson-run.json", JSON.stringify({ at: new Date().toISOString(), routeId, steps }, null, 2));
await browser.close();
const ok = steps.some(step => step.name === "lesson-published-by-adopt" && Boolean(step.contentVersion));
console.log(ok ? "\n逐课链路走通" : "\n逐课链路未走通");
process.exit(ok ? 0 : 1);
