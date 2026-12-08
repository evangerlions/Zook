#!/usr/bin/env node
/**
 * BG07：真实本机网关 + 真实浏览器跑通一次 plan 本地生成，并覆盖浏览器独有的四类故障。
 *
 * 与单测的区别：模型请求由 Chromium 页面里的 `completeWithBrowserModel` 发出，
 * 走真实 CORS 预检、真实网络栈、真实超时与截断语义；网关后面是真实上游模型（不是 mock）。
 *
 * 运行（先起 3102 API、5173 Web、8099 正常网关与 8095–8098 故障网关）：
 *   node --env-file-if-exists=.env.local scripts/lighttick-bg07-browser-run.mjs
 */
import { writeFile, mkdir } from "node:fs/promises";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const PLAYWRIGHT = process.env.PLAYWRIGHT_MODULE ?? "/Volumes/肖豪/project/Zook/node_modules/playwright";
const { chromium } = require(PLAYWRIGHT);
const API = (process.env.LIGHTTICK_API_BASE ?? "http://127.0.0.1:3102").replace(/\/$/, "");
const WEB = process.env.LIGHTTICK_WEB_BASE ?? "http://127.0.0.1:5173";
const OUT = process.env.BG07_OUT ?? "/Volumes/肖豪/project/plan/docs/verification/lighttick-browser-bg07-2026-12-06";
const token = process.env.LIGHTTICK_TOKEN ?? "";
if (!token) throw new Error("LIGHTTICK_TOKEN missing");

// 读取计划需要现行任务 schema 版本，否则服务端按旧客户端拒绝。
const headers = { "content-type": "application/json", authorization: `Bearer ${token}`, "x-lighttick-task-schema": "2" };
const results = [];

async function api(path, method = "GET", body, key) {
  const response = await fetch(API + path, {
    method, headers: { ...headers, ...(key ? { "idempotency-key": key } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const json = await response.json();
  return { httpStatus: response.status, code: json.code, data: json.data, message: json.message };
}

async function goal() {
  const list = await api("/api/v1/lighttick/goals");
  const active = (list.data?.items ?? []).find(item => item.status === "active");
  if (!active) throw new Error("alice has no active goal");
  return active.id;
}

const week = { scene: "week_plan", input: {
  goal_id: await goal(), granularity: "week", period_start: "2026-12-07", period_end: "2026-12-13", available_minutes: 90,
} };

// 同一账号同时只允许一个进行中的尝试；上一次中断可能留下 prepared，先按库里记录清理。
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
const consoleErrors = [];
page.on("console", message => { if (message.type() === "error") consoleErrors.push(message.text().slice(0, 200)); });
await page.goto(WEB + "/grow/", { waitUntil: "domcontentloaded" });

/** 在真实页面里调用应用自己的传输模块；返回 {ok, text, finishReason, code} 供断言。 */
async function inBrowser(baseUrl, model, request, timeoutMs) {
  return page.evaluate(async ({ baseUrl, model, request, timeoutMs }) => {
    const module = await import("/grow/src/shared/ai/browser-model.ts");
    const controller = new AbortController();
    try {
      const result = await module.completeWithBrowserModel(
        { baseUrl, model, apiKey: "" },
        { ...request, timeoutMs },
        controller.signal,
      );
      return { ok: true, text: result.text, finishReason: result.finishReason };
    } catch (error) {
      return { ok: false, code: error?.code ?? error?.name ?? "UNKNOWN", message: String(error?.message ?? error).slice(0, 160) };
    }
  }, { baseUrl, model, request, timeoutMs });
}

async function cancel(generation) {
  if (generation?.id) await api(`/api/v1/lighttick/ai/local-generations/${generation.id}/cancel`, "POST", undefined, crypto.randomUUID());
}

async function prepare(intent, key) {
  const prepared = await api("/api/v1/lighttick/ai/local-generations", "POST", intent, key);
  if (prepared.code !== "OK") throw new Error("prepare failed: " + JSON.stringify(prepared).slice(0, 300));
  return prepared.data;
}

async function submit(generation, text, finishReason, model) {
  return api(`/api/v1/lighttick/ai/local-generations/${generation.id}/result`, "POST", {
    base_revision: generation.revision, digest: generation.digest, output: text,
    finish_reason: finishReason, model,
  }, crypto.randomUUID());
}

function record(name, detail, passed) {
  results.push({ name, passed, ...detail });
  console.log(`${passed ? "PASS" : "FAIL"} ${name}`, JSON.stringify(detail).slice(0, 300));
}

// 1) 真实模型 + 真实浏览器 + 真实 finalize：plan
// 真实模型可能给出越界日期/超预算任务而被领域校验拒绝——这是正确拒绝，不是脚本问题；
// 允许最多 3 次重新准备，逐次记录，避免用一次失败或一次成功代表结论。
{
  const attempts = [];
  for (let index = 0; index < 3; index += 1) {
    const generation = await prepare(week, crypto.randomUUID());
    const answer = await inBrowser("http://127.0.0.1:8099/v1", "qwen3.7-plus", {
      messages: generation.messages, maxOutputTokens: generation.model_requirements.max_output_tokens,
      temperature: generation.model_requirements.temperature,
    }, generation.model_requirements.timeout_ms);
    if (!answer.ok) { attempts.push({ error: answer.code }); await cancel(generation); continue; }
    const submission = await submit(generation, answer.text, answer.finishReason, "qwen3.7-plus");
    const planId = submission.data?.resource_id;
    const plan = planId ? await api("/api/v1/lighttick/plans/" + planId) : null;
    const tasks = planId ? await api("/api/v1/lighttick/plans/" + planId + "/tasks") : null;
    attempts.push({
      bytes: Buffer.byteLength(answer.text), receipt: { code: submission.code, status: submission.data?.status ?? null, message: submission.message ?? null },
      plan: plan?.data ? { status: plan.data.status, tasks: tasks?.data?.items?.length ?? null } : null,
    });
    if (submission.code !== "OK") await cancel(generation);
    if (plan?.data?.status === "proposed" && (tasks?.data?.items?.length ?? 0) === 0) break;
  }
  const won = attempts.find(item => item.plan?.status === "proposed" && item.plan?.tasks === 0);
  record("plan-real", { attempts }, !!won);
}

// 1b) 路线：同一套浏览器传输跑大纲生成（learning_route，8000 输出上限）
{
  const routeId = "plan-bg07-" + Date.now().toString(36);
  const briefInput = {
    scene: "learning_route",
    input: { route_id: routeId, base_revision: 0, brief: {
      goal: "能把一周的阅读笔记整理成可复用的三条结论", level: "beginner", title: "BG07 真实路线",
      pacing: "self_paced", minutes: 20, lesson_count: 2,
    } },
  };
  const attempts = [];
  for (let index = 0; index < 2; index += 1) {
    const generation = await prepare(briefInput, crypto.randomUUID());
    const answer = await inBrowser("http://127.0.0.1:8099/v1", "qwen3.7-plus", {
      messages: generation.messages, maxOutputTokens: generation.model_requirements.max_output_tokens,
      temperature: generation.model_requirements.temperature,
    }, generation.model_requirements.timeout_ms);
    if (!answer.ok) { attempts.push({ error: answer.code }); await cancel(generation); continue; }
    const submission = await submit(generation, answer.text, answer.finishReason, "qwen3.7-plus");
    attempts.push({ bytes: Buffer.byteLength(answer.text), receipt: { code: submission.code, status: submission.data?.status ?? null, message: submission.message ?? null } });
    if (submission.code !== "OK") await cancel(generation);
    if (submission.code === "OK") break;
  }
  record("route-real", { routeId, attempts }, attempts.some(item => item.receipt?.status === "succeeded"));
}

// 2) 截断：finish_reason=length 不得被当成完整输出入库
{
  const generation = await prepare(week, crypto.randomUUID());
  const answer = await inBrowser("http://127.0.0.1:8098/v1", "local-truncate", {
    messages: generation.messages, maxOutputTokens: generation.model_requirements.max_output_tokens,
    temperature: generation.model_requirements.temperature,
  }, generation.model_requirements.timeout_ms);
  // 传输层应直接拒绝截断；同时验证服务端也不接受 finish_reason=length。
  const forged = await submit(generation, '{"tasks":[]}', "length", "local-truncate");
  await cancel(generation);
  record("plan-truncated", {
    browser: answer, forged: { httpStatus: forged.httpStatus, code: forged.code },
  }, !answer.ok && forged.httpStatus === 422 && forged.code === "LIGHTTICK_SCENE_OUTPUT_INVALID");
}

// 3) 结构不兼容：模型回自然语言而非 JSON
{
  const generation = await prepare(week, crypto.randomUUID());
  const answer = await inBrowser("http://127.0.0.1:8094/v1", "local-badjson", {
    messages: generation.messages, maxOutputTokens: generation.model_requirements.max_output_tokens,
    temperature: generation.model_requirements.temperature,
  }, generation.model_requirements.timeout_ms);
  const submission = answer.ok ? await submit(generation, answer.text, answer.finishReason, "local-badjson") : null;
  await cancel(generation);
  record("plan-not-json", {
    browser: { ok: answer.ok, textPrefix: answer.text?.slice(0, 20) },
    submission: submission ? { status: submission.status, code: submission.data?.code ?? submission.code } : null,
  }, answer.ok && submission?.httpStatus === 422 && submission.code === "LIGHTTICK_SCENE_OUTPUT_INVALID");
}

// 4) 超时：页面 1.2s 超时，网关 6s 才回；不得重试、不得落库
{
  const generation = await prepare(week, crypto.randomUUID());
  const answer = await inBrowser("http://127.0.0.1:8097/v1", "local-slow", {
    messages: generation.messages, maxOutputTokens: generation.model_requirements.max_output_tokens,
    temperature: generation.model_requirements.temperature,
  }, 1200);
  const status = await api(`/api/v1/lighttick/ai/local-generations/${generation.id}`);
  await cancel(generation);
  record("plan-timeout", { browser: { ok: answer.ok, code: answer.code }, attempt: status.data?.status },
    !answer.ok && answer.code === "TIMEOUT" && status.data?.status === "prepared");
}

// 5) 5xx：上游错误必须被脱敏，不把正文抛给页面
{
  const generation = await prepare(week, crypto.randomUUID());
  const answer = await inBrowser("http://127.0.0.1:8095/v1", "local-error", {
    messages: generation.messages, maxOutputTokens: generation.model_requirements.max_output_tokens,
    temperature: generation.model_requirements.temperature,
  }, generation.model_requirements.timeout_ms);
  await cancel(generation);
  record("plan-upstream-500", { browser: answer },
    !answer.ok && !/Local gateway upstream failure/.test(JSON.stringify(answer)));
}

// 6) CORS：未授权的来源不得拿到响应
{
  const generation = await prepare(week, crypto.randomUUID());
  const answer = await inBrowser("http://127.0.0.1:8096/v1", "local-nocors", {
    messages: generation.messages, maxOutputTokens: generation.model_requirements.max_output_tokens,
    temperature: generation.model_requirements.temperature,
  }, generation.model_requirements.timeout_ms);
  await cancel(generation);
  record("plan-cors-blocked", { browser: answer }, !answer.ok);
}

await mkdir(OUT, { recursive: true });
await writeFile(OUT + "/run.json", JSON.stringify({ at: new Date().toISOString(), week, results, consoleErrors }, null, 2));
await page.screenshot({ path: OUT + "/page.png", fullPage: false });
await browser.close();
console.log(`\n${results.filter(item => item.passed).length}/${results.length} passed → ${OUT}/run.json`);
process.exit(results.every(item => item.passed) ? 0 : 1);
