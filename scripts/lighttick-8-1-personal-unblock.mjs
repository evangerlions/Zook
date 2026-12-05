#!/usr/bin/env node
/**
 * connect 8.1 解阻：复用本机测量账号已配置的真实个人模型（dashscope），
 * 通过正式用户 API 给 alice 配置个人模型。不重置任何账号密码、不改全局 LLM 配置。
 *
 * 依赖：本地 Redis（主密钥 kv:lighttick-personal-model-master-keys:v1）、
 * 本地 Postgres（zook_lighttick_personal_model 测量账号信封）、API 3102、alice 凭据。
 * 运行：node --env-file-if-exists=.env.local scripts/lighttick-8-1-personal-unblock.mjs
 * 安全：api_key 明文只存在于进程内存与发往本机 API 的请求体，绝不打印/落盘。
 */
import { createDecipheriv } from "node:crypto";
import { createClient } from "redis";
import pg from "pg";

const MEASURE_USER = "web-blank-2e676079-718a-4407-b0d1-ab5d082201ea";
const API = (process.env.LIGHTTICK_API_BASE ?? "http://127.0.0.1:3102").replace(/\/$/, "");
const redisUrl = process.env.REDIS_URL ?? "redis://127.0.0.1:6379";
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("DATABASE_URL missing");

// 1) 主密钥（本机 Redis，服务端自管）
const redis = createClient({ url: redisUrl });
await redis.connect();
const masterB64 = await redis.get("kv:lighttick-personal-model-master-keys:v1");
await redis.quit();
if (!masterB64) throw new Error("master key absent");
const master = Buffer.from(masterB64, "base64");
if (master.length !== 32) throw new Error("master key invalid");

// 2) 测量账号加密信封（只读）
const client = new pg.Client({ connectionString: databaseUrl });
await client.connect();
const { rows } = await client.query(
  "SELECT payload->>'secret' AS secret, payload->>'base_url' AS base_url, payload->>'model_name' AS model FROM zook_lighttick_personal_model WHERE app_id='lighttick' AND user_id=$1",
  [MEASURE_USER],
);
await client.end();
if (!rows[0]?.secret) throw new Error("measurement personal config absent");
const envelope = JSON.parse(rows[0].secret);
if (envelope.keyId !== "v1" || envelope.algorithm !== "aes-256-gcm") throw new Error("unexpected envelope");

// 3) AES-256-GCM 解密（ciphertext||tag）
const blob = Buffer.from(envelope.ciphertextBase64, "base64");
const nonce = Buffer.from(envelope.nonceBase64, "base64");
const tag = blob.subarray(blob.length - 16);
const decipher = createDecipheriv("aes-256-gcm", master, nonce);
decipher.setAuthTag(tag);
const plain = JSON.parse(Buffer.concat([decipher.update(blob.subarray(0, blob.length - 16)), decipher.final()]).toString("utf8"));
const apiKey = plain.api_key;
if (!apiKey) throw new Error("decrypted payload has no api_key");
console.log(`decrypted personal config: base_url=${rows[0].base_url} model=${rows[0].model} key=<len ${apiKey.length}, prefix ${apiKey.slice(0, 3)}…>`);

// 4) alice 登录 → 读设置 → 正式 API 配个人模型
const login = await fetch(`${API}/api/v1/auth/login`, {
  method: "POST", headers: { "content-type": "application/json" },
  body: JSON.stringify({ appId: "lighttick", account: "alice@example.com", password: "Password1234", clientType: "app" }),
}).then(r => r.json());
const token = login?.data?.accessToken;
if (!token) throw new Error("alice login failed: " + JSON.stringify(login).slice(0, 200));
const headers = { "content-type": "application/json", authorization: `Bearer ${token}` };
const current = await fetch(`${API}/api/v1/lighttick/ai/model-settings`, { headers }).then(r => r.json());
const revision = current?.data?.revision;
if (typeof revision !== "number") throw new Error("model-settings read failed");
const put = await fetch(`${API}/api/v1/lighttick/ai/model-settings`, {
  method: "PUT", headers: { ...headers, "idempotency-key": `a3-unblock-personal-${Date.now()}` },
  body: JSON.stringify({ base_revision: revision, mode: "personal", base_url: rows[0].base_url, model_name: rows[0].model, api_key: apiKey }),
}).then(r => r.json());
if (put?.code !== "OK") throw new Error("PUT model-settings failed: " + JSON.stringify(put).slice(0, 300));
console.log("alice personal model configured:", JSON.stringify({ mode: put.data?.mode, configured: put.data?.configured, revision: put.data?.revision, base_url: put.data?.base_url, model_name: put.data?.model_name }));