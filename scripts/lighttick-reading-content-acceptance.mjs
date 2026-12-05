import assert from "node:assert/strict";

/**
 * 站内阅读（抓正文）API 级验收。
 *
 * 需要真实公网：成功路径抓 go.dev 的公开文档页；失败路径抓 example.com（正文太短）。
 * 环境变量：LIGHTTICK_DEV_BASE_URL / LIGHTTICK_DEV_ACCOUNT / LIGHTTICK_DEV_PASSWORD
 *
 * 造出来的文章登记到 created，断言失败也要在 finally 里删掉：
 * 只在末尾删会在中途失败时把「只有占位正文的假全文」留在开发库里。
 */

const baseUrl = (process.env.LIGHTTICK_DEV_BASE_URL ?? "http://127.0.0.1:3101").replace(/\/$/, "");
const account = process.env.LIGHTTICK_DEV_ACCOUNT ?? "alice@example.com";
const password = process.env.LIGHTTICK_DEV_PASSWORD ?? "Password1234";
const runId = `${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;

function record(step, detail = {}) {
  console.log(`${step}: ${JSON.stringify(detail)}`);
}

async function request(label, path, { method = "GET", token, body, expected = [200] } = {}) {
  const headers = {
    accept: "application/json", "x-app-id": "lighttick",
    "x-client-platform": "web", "x-lighttick-task-schema": "2",
  };
  if (body !== undefined) headers["content-type"] = "application/json";
  if (token) headers.authorization = `Bearer ${token}`;
  const response = await fetch(`${baseUrl}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const payload = await response.json().catch(() => ({}));
  if (!expected.includes(response.status)) {
    record(`${label} FAILED`, { status: response.status, code: payload.code, message: payload.message });
    throw new Error(`${label}: HTTP ${response.status} ${payload.code ?? "UNKNOWN"}`);
  }
  record(label, { status: response.status, code: payload.code ?? "OK" });
  return { status: response.status, data: payload.data, code: payload.code };
}

const token = (await request("login", "/api/v1/auth/login", {
  method: "POST", body: { appId: "lighttick", account, password, clientType: "app" },
})).data.accessToken;
const ARTICLES = "/api/v1/lighttick/reading/articles";
const created = [];

async function create(url, title) {
  const result = await request(`create ${title}`, ARTICLES, {
    method: "POST", token, body: { url, title, source: "验收", topic: "科技", summary: "只有摘要" },
  });
  created.push(result.data.article.id);
  return result.data.article;
}

try {
  // 1. 成功：抓公开文档页，存成全文并记录抓取时间。
  const full = await create(`https://go.dev/doc/effective_go?run=${runId}`, `抓正文验收 ${runId}`);
  const fetched = await request("fetch content", `${ARTICLES}/${full.id}/content`, { method: "POST", token, body: {} });
  assert.equal(fetched.data.article.body_kind, "full");
  assert.ok(fetched.data.article.body_fetched_at, "抓取后必须有 body_fetched_at");
  assert.ok(fetched.data.fetched.chars > 1000, `正文过短：${fetched.data.fetched.chars}`);
  assert.match(fetched.data.article.body, /Effective Go/);

  // 2. 幂等：已有全文时不重抓，时间戳不变。
  const again = await request("fetch again", `${ARTICLES}/${full.id}/content`, { method: "POST", token, body: {} });
  assert.equal(again.data.fetched.at, fetched.data.fetched.at, "默认不应重抓");

  // 3. force 重新抓。
  const forced = await request("fetch force", `${ARTICLES}/${full.id}/content`, { method: "POST", token, body: { force: true } });
  assert.ok(forced.data.fetched.at >= fetched.data.fetched.at);

  // 4. 抓不到正文：example.com 只有一句话，如实 422，且不覆盖原内容。
  const thin = await create(`https://example.com/?run=${runId}`, `薄页面验收 ${runId}`);
  await request("thin page", `${ARTICLES}/${thin.id}/content`, { method: "POST", token, body: {}, expected: [422] });
  const thinDetail = await request("thin detail", `${ARTICLES}/${thin.id}`, { token });
  assert.equal(thinDetail.data.article.body_kind, "none");
  assert.equal(thinDetail.data.article.body, "");

  // 5. 内网地址：创建可以（只是个链接），抓取一律拒绝。
  const blocked = await create(`http://127.0.0.1:3101/healthz?run=${runId}`, `内网验收 ${runId}`);
  const blockedResult = await request("blocked host", `${ARTICLES}/${blocked.id}/content`, {
    method: "POST", token, body: {}, expected: [422],
  });
  assert.equal(blockedResult.code, "READING_FETCH_BLOCKED");

  // 6. 错误方法。
  await request("wrong method", `${ARTICLES}/${full.id}/content`, { token, expected: [405] });
} finally {
  // 失败路径也要清干净：只留「抓正文验收」这类带 runId 的记录同样会污染文章库。
  for (const id of created) {
    await request(`delete ${id}`, `${ARTICLES}/${id}`, { method: "DELETE", token, expected: [200, 204, 404] })
      .catch(() => {});
  }
  record("done", { run_id: runId, cleaned: created.length });
}
