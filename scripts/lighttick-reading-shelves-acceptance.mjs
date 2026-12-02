import assert from "node:assert/strict";

/**
 * 「文章库整理」验收：归档 / 在读筛选 / 今日换一篇。
 *
 * 依赖：API（默认 3101）+ 真实 PostgreSQL（已跑 154 迁移）。
 * 环境变量：LIGHTTICK_DEV_BASE_URL / LIGHTTICK_DEV_ACCOUNT / LIGHTTICK_DEV_PASSWORD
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
    accept: "application/json",
    "x-app-id": "lighttick",
    "x-client-platform": "web",
    "x-lighttick-task-schema": "2",
  };
  if (body !== undefined) headers["content-type"] = "application/json";
  if (token) headers.authorization = `Bearer ${token}`;
  const response = await fetch(`${baseUrl}${path}`, {
    method, headers, body: body === undefined ? undefined : JSON.stringify(body),
  });
  const payload = await response.json().catch(() => ({}));
  if (!expected.includes(response.status)) {
    record(`${label} FAILED`, { status: response.status, code: payload.code, message: payload.message });
    throw new Error(`${label} failed: HTTP ${response.status} ${payload.code ?? "UNKNOWN"}`);
  }
  record(label, { status: response.status, code: payload.code ?? "OK" });
  return { status: response.status, data: payload.data, code: payload.code };
}

const login = await request("login", "/api/v1/auth/login", {
  method: "POST",
  body: { appId: "lighttick", account, password, clientType: "app" },
});
const token = login.data?.accessToken;
assert.equal(typeof token, "string");

const ARTICLES = "/api/v1/lighttick/reading/articles";

const created = [];
try {
  // 1. 建 5 篇，URL 带 runId 避免和上次运行判重。
  for (let index = 0; index < 5; index += 1) {
    const result = await request(`create article ${index}`, ARTICLES, {
      method: "POST", token,
      body: {
        url: `https://example.com/shelves-${runId}-${index}`,
        title: `整理验收 ${index}`,
        source: "验收",
        topic: index % 2 === 0 ? "心理" : "科技",
        summary: "摘要",
        body: "正文",
        body_kind: "full",
      },
    });
    created.push(result.data.article);
  }

  // 2. 归档一篇：默认列表 / 未读 都看不到，archived 才看得到，archived_at 有值。
  const target = created[0];
  const archived = await request("archive article", `${ARTICLES}/${target.id}`, {
    method: "PATCH", token, body: { base_version: target.revision, archived: true },
  });
  assert.ok(archived.data.archived_at, "archived_at must be set");

  const allList = await request("list all", `${ARTICLES}?limit=500`, { token });
  assert.ok(!allList.data.items.some((item) => item.id === target.id), "default list must exclude archived");
  const archivedList = await request("list archived", `${ARTICLES}?filter=archived&limit=500`, { token });
  assert.ok(archivedList.data.items.some((item) => item.id === target.id), "archived filter must include it");

  // 3. 在读筛选：给一篇写 30% 进度，reading 只应含它。
  const reading = created[1];
  await request("save progress", `${ARTICLES}/${reading.id}/state`, {
    method: "PUT", token, body: { base_version: 0, position_ratio: 30 },
  });
  const readingList = await request("list reading", `${ARTICLES}?filter=reading&limit=500`, { token });
  assert.ok(readingList.data.items.some((item) => item.id === reading.id), "reading filter must include the article in progress");
  for (const item of readingList.data.items) {
    assert.ok(item.position_ratio > 0, "reading filter must only return started articles");
    assert.equal(item.completed_at, null, "reading filter must exclude completed articles");
  }

  // 4. 今日三篇，且归档文章不应出现。
  const daily = await request("daily", "/api/v1/lighttick/reading/daily", { token });
  assert.ok(daily.data.items.length >= 1, "daily should pick at least one");
  assert.ok(!daily.data.items.some((item) => item.id === target.id), "archived must not be picked");

  // 5. 换一篇 ordinal=1：返回整组，且换了、且不与另一条重复。
  const before = daily.data.items.map((item) => item.id);
  if (daily.data.items.length >= 2) {
    const replaced = await request("replace daily", "/api/v1/lighttick/reading/daily/replace", {
      method: "POST", token, body: { ordinal: 1 },
    });
    assert.equal(replaced.data.items.length, daily.data.items.length);
    const next = replaced.data.items.find((item) => item.ordinal === 1);
    assert.notEqual(next.id, before[0], "must swap to a different article");
    assert.ok(!replaced.data.items.some((item) => item.ordinal !== 1 && item.id === next.id), "must not collide with sibling picks");
    record("replace swapped", { from: before[0], to: next.id, reason: next.reason });
  } else {
    record("replace skipped", { reason: "only one daily item" });
  }

  // 6. 非法输入：ordinal=9 → 422；GET → 405。
  await request("replace bad ordinal", "/api/v1/lighttick/reading/daily/replace", {
    method: "POST", token, body: { ordinal: 9 }, expected: [422],
  });
  await request("replace wrong method", "/api/v1/lighttick/reading/daily/replace", { token, expected: [405] });

  // 7. 取消归档后回到默认列表。
  const restored = await request("restore article", `${ARTICLES}/${target.id}`, {
    method: "PATCH", token, body: { base_version: archived.data.revision, archived: false },
  });
  assert.equal(restored.data.archived_at, null);
  const afterRestore = await request("list all again", `${ARTICLES}?limit=500`, { token });
  assert.ok(afterRestore.data.items.some((item) => item.id === target.id), "restored article must be back");
} finally {
  // 失败也要删：这些是验收造的数据，留在库里会变成「有全文却只有占位正文」的假文章。
  for (const article of created) {
    await request(`delete ${article.id}`, `${ARTICLES}/${article.id}`, { method: "DELETE", token, expected: [200, 204, 404] })
      .catch(() => {});
  }
  record("done", { run_id: runId, cleaned: created.length });
}
