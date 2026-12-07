#!/usr/bin/env node
/**
 * 课节腿诊断：对已发布路线准备真实课节生成，保存模型原文并逐项比对质量门的硬要求，
 * 用来定位「课节输出未通过场景校验」的具体缺口（不改服务端逻辑、不用假数据）。
 */
import { writeFile } from "node:fs/promises";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_MODULE ?? "/Volumes/肖豪/project/Zook/node_modules/playwright");
const API = "http://127.0.0.1:3102/api/v1/lighttick";
const ROUTE_ID = process.env.ROUTE_ID ?? "plan-bg07-lesson-mxbemfa8";
const BASE_REVISION = Number(process.env.BASE_REVISION ?? 2);
const token = process.env.LIGHTTICK_TOKEN;
const headers = { "content-type": "application/json", authorization: `Bearer ${token}` };

const json = async (path, method = "GET", body, key) => {
  const response = await fetch(API + path, { method, headers: { ...headers, ...(key ? { "idempotency-key": key } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
  return { httpStatus: response.status, ...(await response.json()) };
};

const prepared = await json("/ai/local-generations", "POST", { scene: "learning_lesson", input: {
  route_id: ROUTE_ID, base_revision: BASE_REVISION, number: 1,
  sources: [{ kind: "text", title: "会议纪要（已核对）", text: "本周例会议定：一，周五前提交排期表；二，预算上限 8 万；三，下月复核供应商。" }],
} }, crypto.randomUUID());
if (prepared.code !== "OK") { console.log("prepare:", prepared.code, prepared.message); process.exit(1); }
const generation = prepared.data;

const browser = await chromium.launch();
const page = await browser.newPage();
await page.goto("http://127.0.0.1:5173/grow/", { waitUntil: "domcontentloaded" });
const answer = await page.evaluate(async generation => {
  const module = await import("/grow/src/shared/ai/browser-model.ts");
  try {
    const result = await module.completeWithBrowserModel({ baseUrl: "http://127.0.0.1:8099/v1", model: "qwen3.7-plus", apiKey: "" }, {
      messages: generation.messages, maxOutputTokens: generation.model_requirements.max_output_tokens,
      temperature: generation.model_requirements.temperature, timeoutMs: generation.model_requirements.timeout_ms,
    }, new AbortController().signal);
    return { ok: true, text: result.text, finishReason: result.finishReason };
  } catch (error) { return { ok: false, code: error?.code, message: String(error?.message).slice(0, 200) }; }
}, generation);
await browser.close();
if (!answer.ok) { console.log("transport:", answer.code, answer.message); process.exit(1); }

await writeFile("/tmp/lv-lesson-raw.json", answer.text);
const parsed = JSON.parse(answer.text.replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, ""));
const content = String(parsed.content ?? "");
const design = parsed.design;
const headings = [...content.matchAll(/^#{1,6}\s*(.+)$/gm)].map(match => match[1].trim());
console.log(JSON.stringify({
  finishReason: answer.finishReason, bytes: Buffer.byteLength(answer.text),
  keys: Object.keys(parsed), hasDesign: design !== undefined,
  designKeys: design ? Object.keys(design) : null, headings,
  contentChars: content.length, referencesChars: String(parsed.references ?? "").length,
}, null, 2));
