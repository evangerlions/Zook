#!/usr/bin/env node
/**
 * BG07 本机模型网关：在 127.0.0.1 起一个 OpenAI 兼容端点，让浏览器页面像连 Ollama/LM Studio 一样直连它。
 *
 * - 真实模式（默认）：AUTHORIZATION 由网关自己加，密钥只读解自测量账号的既有信封，页面无需带 key
 *   （这正是「本机服务无密钥」的真实形态）。密钥只存进程内存，不打印、不落盘。
 * - 故障模式（FAULT=truncate|error|slow|badjson|nocors）：用于覆盖截断、5xx、超时、结构不兼容与
 *   CORS 拒绝这几类浏览器独有的坑；这些是协议边界，不作质量证据。
 *
 * 运行：
 *   node --env-file-if-exists=.env.local scripts/lighttick-bg07-local-gateway.mjs            # 8099
 *   PORT=8098 FAULT=truncate node ... scripts/lighttick-bg07-local-gateway.mjs               # 故障网关
 */
import { createDecipheriv } from "node:crypto";
import { createServer } from "node:http";
import { createClient } from "redis";
import pg from "pg";

const PORT = Number(process.env.PORT ?? 8099);
const FAULT = process.env.FAULT ?? "none";
const ALLOWED = (process.env.ALLOWED_ORIGINS ?? "http://127.0.0.1:5173,http://localhost:5173").split(",");
const MEASURE_USER = "web-blank-2e676079-718a-4407-b0d1-ab5d082201ea";
const databaseUrl = process.env.DATABASE_URL;
const redisUrl = process.env.REDIS_URL ?? "redis://127.0.0.1:6379";

let upstreamBase = "", apiKey = "", model = "";

if (FAULT === "none" || FAULT === "slow" || FAULT === "error") {
  if (!databaseUrl) throw new Error("DATABASE_URL missing");
  const redis = createClient({ url: redisUrl });
  await redis.connect();
  const masterB64 = await redis.get("kv:lighttick-personal-model-master-keys:v1");
  await redis.quit();
  const master = Buffer.from(masterB64 ?? "", "base64");
  if (master.length !== 32) throw new Error("master key invalid");
  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  const { rows } = await client.query(
    "SELECT payload->>'secret' AS secret, payload->>'base_url' AS base_url, payload->>'model' AS model FROM zook_lighttick_personal_model WHERE app_id='lighttick' AND user_id=$1",
    [MEASURE_USER],
  );
  await client.end();
  if (!rows[0]?.secret) throw new Error("measurement personal config absent");
  const envelope = JSON.parse(rows[0].secret);
  const blob = Buffer.from(envelope.ciphertextBase64, "base64");
  const decipher = createDecipheriv("aes-256-gcm", master, Buffer.from(envelope.nonceBase64, "base64"));
  decipher.setAuthTag(blob.subarray(blob.length - 16));
  const plain = JSON.parse(Buffer.concat([decipher.update(blob.subarray(0, blob.length - 16)), decipher.final()]).toString("utf8"));
  apiKey = plain.api_key;
  upstreamBase = String(rows[0].base_url).replace(/\/$/, "");
  model = rows[0].model ?? plain.model_name;
  console.log(`gateway ready on ${PORT} fault=${FAULT} upstream=${new URL(upstreamBase).host} model=${model} key=<len ${apiKey.length}>`);
}

function cors(origin) {
  const headers = { Vary: "Origin" };
  if (FAULT === "nocors") return headers;
  if (origin && ALLOWED.includes(origin)) {
    headers["Access-Control-Allow-Origin"] = origin;
    headers["Access-Control-Allow-Headers"] = "authorization, content-type";
    headers["Access-Control-Allow-Methods"] = "POST, GET, OPTIONS";
    headers["Access-Control-Max-Age"] = "600";
  }
  return headers;
}

function readBody(request) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    request.on("data", chunk => { chunks.push(chunk); if (Buffer.concat(chunks).length > 2_000_000) reject(new Error("body too large")); });
    request.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    request.on("error", reject);
  });
}

const canned = (content, finish) => ({
  id: "chatcmpl-local-" + Date.now(), object: "chat.completion", created: Math.floor(Date.now() / 1000), model,
  choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: finish }],
  usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
});

const server = createServer(async (request, response) => {
  const origin = request.headers.origin;
  const headers = { "content-type": "application/json", ...cors(origin) };
  if (request.method === "OPTIONS") { response.writeHead(204, headers); response.end(); return; }
  if (request.method === "GET" && request.url.startsWith("/v1/models")) {
    response.writeHead(200, headers);
    response.end(JSON.stringify({ object: "list", data: [{ id: model || "local", object: "model" }] }));
    return;
  }
  if (request.method !== "POST" || !request.url.startsWith("/v1/chat/completions")) {
    response.writeHead(404, headers); response.end(JSON.stringify({ error: { message: "not found" } })); return;
  }
  let body;
  try { body = JSON.parse(await readBody(request)); } catch { response.writeHead(400, headers); response.end("{\"error\":{\"message\":\"bad request\"}}"); return; }
  try {
    if (FAULT === "error") { response.writeHead(500, headers); response.end(JSON.stringify({ error: { message: "Local gateway upstream failure" } })); return; }
    if (FAULT === "badjson") { response.writeHead(200, headers); response.end(JSON.stringify(canned("这不是 JSON，本机模型跑偏了", "stop"))); return; }
    if (FAULT === "truncate") {
      response.writeHead(200, headers);
      response.end(JSON.stringify(canned('{"tasks":[{"title":"被截', "length")));
      return;
    }
    if (FAULT === "slow") await new Promise(resolve => setTimeout(resolve, 6000));
    const started = Date.now();
    const upstream = await fetch(upstreamBase + "/chat/completions", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({
        model, messages: body.messages, temperature: body.temperature ?? 0.2,
        max_tokens: body.max_tokens, response_format: body.response_format,
        // 本机常驻模型的默认形态：关闭思考链，避免把预算烧在推理 token 上（可用 ENABLE_THINKING=1 覆盖）。
        enable_thinking: body.enable_thinking ?? process.env.ENABLE_THINKING === "1",
      }),
      signal: AbortSignal.timeout(Number(process.env.UPSTREAM_TIMEOUT_MS ?? 120_000)),
    });
    const text = await upstream.text();
    console.log(`upstream ${upstream.status} ${Date.now() - started}ms bytes=${Buffer.byteLength(text)}`);
    response.writeHead(upstream.status, headers);
    response.end(text);
  } catch (error) {
    console.log("upstream error", error?.name ?? "unknown");
    response.writeHead(502, headers);
    response.end(JSON.stringify({ error: { message: "本机网关无法连接上游模型。" } }));
  }
});

server.listen(PORT, "127.0.0.1", () => console.log(`listening 127.0.0.1:${PORT} fault=${FAULT} cors=${FAULT === "nocors" ? "off" : "on"}`));
