import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

/**
 * 「AI 找文章」（阅读发现）API 级验收。
 *
 * 核对四条诚实边界：
 *   1. 全网搜索 + AI 筛选真的发生：basis=ai_curated，候选 URL 全部来自搜索上游，
 *      mock 故意混入的「标签列表页」必须被筛掉；
 *   2. 搜索上游失败 → 502 READING_DISCOVERY_UPSTREAM_FAILED，不产出假候选；
 *   3. 未配置/未登录/非法输入分别 503/401/422；
 *   4. 候选收录走既有 POST /reading/articles，判重仍然生效。
 *
 * 依赖：API（默认 3100）+ 真实 PostgreSQL + 本机 mock（scripts/lighttick-llm-mock.mjs，
 * 提供 /v1/tools/search 与 reading_discovery 场景）。先运行
 * scripts/lighttick-reading-discovery-local-config.ts 把搜索上游指向 mock。
 *
 * 环境变量：LIGHTTICK_DEV_BASE_URL / LIGHTTICK_DEV_ACCOUNT / LIGHTTICK_DEV_PASSWORD
 *          LIGHTTICK_READING_DISCOVERY_EVIDENCE
 */

const baseUrl = (process.env.LIGHTTICK_DEV_BASE_URL ?? "http://127.0.0.1:3100").replace(/\/$/, "");
const account = process.env.LIGHTTICK_DEV_ACCOUNT ?? "alice@example.com";
const password = process.env.LIGHTTICK_DEV_PASSWORD ?? "Password1234";
const evidencePath = process.env.LIGHTTICK_READING_DISCOVERY_EVIDENCE ?? "";
const runId = `${Date.now()}-${Math.random().toString(16).slice(2, 10)}`;

const evidence = { started_at: new Date().toISOString(), base_url: baseUrl, account, steps: [] };
function record(step, detail = {}) {
  evidence.steps.push({ step, at: new Date().toISOString(), ...detail });
  console.log(`${step}: ${JSON.stringify(detail)}`);
}

async function request(label, path, { method = "GET", token, body, expected = [200] } = {}) {
  const headers = {
    accept: "application/json",
    "x-app-id": "lighttick",
    "x-client-platform": "web",
    "x-lighttick-task-schema": "2",
  };
  if (body !== undefined) headers["content-type"] = "application/json";
  if (token) headers.authorization = `Bearer ${token}`;
  const response = await fetch(`${baseUrl}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const payload = await response.json().catch(() => ({}));
  if (!expected.includes(response.status)) {
    record(`${label} FAILED`, { status: response.status, code: payload.code, message: payload.message });
    throw new Error(`${label} failed: HTTP ${response.status} ${payload.code ?? "UNKNOWN"} ${payload.message ?? ""}`.trim());
  }
  record(label, { status: response.status, code: payload.code ?? "OK" });
  return { status: response.status, data: payload.data, code: payload.code };
}

const login = await request("login", "/api/v1/auth/login", {
  method: "POST",
  body: { appId: "lighttick", account, password, clientType: "app" },
});
const token = login.data?.accessToken;
assert.equal(typeof token, "string", "login must return an access token");

const DISCOVERY = "/api/v1/lighttick/reading/discovery";
const ARTICLES = "/api/v1/lighttick/reading/articles";
const tracked = [];

try {
  // 0. 未登录 401；非法输入 422；GET 405
  await request("discovery without token", DISCOVERY, { method: "POST", body: { query: "科技" }, expected: [401] });
  await request("discovery empty query", DISCOVERY, { method: "POST", token, body: {}, expected: [422] });
  await request("discovery wrong method", DISCOVERY, { token, expected: [405] });

  // 1. 配置缓存最长 30s：种子刚写时可能仍 503，轮询到可用为止。
  // 查询带 runId：mock 的候选 URL 由查询派生，保证跨次运行不撞判重。
  const discoveryQuery = `最近科技热门-${runId}`;
  let curated;
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const response = await fetch(`${baseUrl}${DISCOVERY}`, {
      method: "POST",
      headers: { accept: "application/json", "content-type": "application/json", authorization: `Bearer ${token}`, "x-app-id": "lighttick", "x-client-platform": "web", "x-lighttick-task-schema": "2" },
      body: JSON.stringify({ query: discoveryQuery, topic: "科技" }),
    });
    const payload = await response.json().catch(() => ({}));
    if (response.status === 200) { curated = payload.data; record("discovery curated", { status: 200, basis: curated.basis, candidates: curated.candidates.length }); break; }
    if (response.status !== 503 || payload.code !== "READING_DISCOVERY_UNAVAILABLE") {
      record("discovery curated FAILED", { status: response.status, code: payload.code });
      throw new Error(`discovery failed: HTTP ${response.status} ${payload.code}`);
    }
    await new Promise(resolve => setTimeout(resolve, 2000));
  }
  assert.ok(curated, "discovery must become available after local config seeding");
  assert.equal(curated.basis, "ai_curated", "mock 上游齐全时必须走 AI 筛选，而不是降级");
  assert.ok(curated.candidates.length >= 1 && curated.candidates.length <= 7);
  // query 已含「科技」时不重复拼接 topic。
  assert.equal(curated.query_used, discoveryQuery);
  for (const candidate of curated.candidates) {
    assert.ok(candidate.url.startsWith("https://articles.example.com/"), "URL 必须来自搜索上游");
    assert.ok(!candidate.url.includes("/tags/"), "列表页必须被 AI 筛掉");
    assert.ok(candidate.summary.length > 0 && candidate.reason.length > 0);
    // 搜索上游在 need_content=true 时必须带正文节选，否则收录进库还是「只有链接」。
    assert.ok(typeof candidate.excerpt === "string" && candidate.excerpt.length > 20, "候选必须带上游节选");
    assert.equal(candidate.topic, "科技");
    assert.equal(candidate.source, "articles.example.com");
  }

  // 2. 搜索上游失败 → 502，不产出假候选
  const upstream = await request("discovery upstream failure", DISCOVERY, {
    method: "POST", token, body: { query: "模拟搜索失败" }, expected: [502],
  });
  assert.equal(upstream.code, "READING_DISCOVERY_UPSTREAM_FAILED");

  // 3. 收录候选：走既有文章库接口，判重仍生效
  const pick = curated.candidates[0];
  const created = await request("collect candidate", ARTICLES, {
    method: "POST", token, expected: [200, 201],
    body: { url: pick.url, title: pick.title, topic: pick.topic, summary: pick.summary, body: pick.excerpt, body_kind: "excerpt" },
  });
  assert.equal(created.data.duplicate, false);
  tracked.push(created.data.article.id);
  const again = await request("collect duplicate", ARTICLES, {
    method: "POST", token, expected: [200, 201],
    body: { url: `${pick.url}?utm_source=${runId}`, title: pick.title, topic: pick.topic, summary: pick.summary },
  });
  assert.equal(again.data.duplicate, true);
  assert.equal(again.data.article.id, created.data.article.id);

  // 收录后必须真的能读到节选，且只标「节选」而不是全文。
  const stored = created.data.article;
  assert.equal(stored.body_kind, "excerpt", "收录的正文必须标为节选");
  assert.ok(stored.body.includes("正文节选"), "收录后正文不能为空，否则导读还是只能靠标题");

  record("discovery acceptance passed", {
    candidates: curated.candidates.length, collected: stored.id,
    body_kind: stored.body_kind, body_chars: [...stored.body].length,
  });
  if (evidencePath) {
    mkdirSync(dirname(evidencePath), { recursive: true });
    writeFileSync(evidencePath, JSON.stringify({ ...evidence, finished_at: new Date().toISOString() }, null, 2));
  }
} finally {
  // 断言失败也要收回：收录验收造的文章不删，就会在文章库里留下假候选。
  for (const id of tracked) {
    await request(`delete ${id}`, `${ARTICLES}/${id}`, { method: "DELETE", token, expected: [200, 204, 404] })
      .catch(() => {});
  }
}
