import assert from "node:assert/strict";
import { createServer } from "node:http";

/**
 * 站内阅读（抓正文）边界验收。
 *
 * 覆盖负向与边界：鉴权/方法/不存在、超时、超大页面、非 HTML、空页/导航页、
 * URL 协议与凭据、内网/云元数据、重定向到内网与重定向循环、force 幂等与类型。
 *
 * 运行前需要 API 放开本地 fixture：
 *   PORT=3101 LIGHTTICK_READING_FETCH_ALLOW_HOSTS=127.0.0.1:8093 node --experimental-transform-types --env-file-if-exists=.env.local scripts/dev.ts
 * 环境变量：LIGHTTICK_DEV_BASE_URL / LIGHTTICK_DEV_ACCOUNT / LIGHTTICK_DEV_PASSWORD
 */

const baseUrl = (process.env.LIGHTTICK_DEV_BASE_URL ?? "http://127.0.0.1:3101").replace(/\/$/, "");
const account = process.env.LIGHTTICK_DEV_ACCOUNT ?? "alice@example.com";
const password = process.env.LIGHTTICK_DEV_PASSWORD ?? "Password1234";
const runId = `${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
const hits = new Map();
const results = [];

function record(name, detail, ok) {
  console.log(`[${ok ? "PASS" : "FAIL"}] ${name} :: ${JSON.stringify({ ...detail, ok })}`);
  results.push({ name, ok });
}

// ---------- 本地 fixture ----------
const page = (title, body) =>
  `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title></head><body><article><h1>${title}</h1>${body}</article></body></html>`;
const paragraphs = (word = "边界验收正文") =>
  Array.from({ length: 40 }, (_, index) =>
    `<p>${word} 第 ${index + 1} 段，用于满足正文长度阈值，确保抽取器认为这是一篇真正可读的文章。</p>`).join("");
const flakyState = { served: false };

const server = createServer((req, res) => {
  const url = new URL(req.url, "http://127.0.0.1:8093");
  hits.set(url.pathname, (hits.get(url.pathname) ?? 0) + 1);
  const send = (status, headers, body) => { res.writeHead(status, headers); res.end(body); };
  switch (url.pathname) {
    case "/article":
      return send(200, { "content-type": "text/html; charset=utf-8" }, page("fixture 正文", paragraphs()));
    case "/plain":
      return send(200, { "content-type": "text/plain; charset=utf-8" }, "纯文本文档\n\n".repeat(60));
    case "/no-type":
      return send(200, {}, page("无 content-type", paragraphs()));
    case "/slow":
      setTimeout(() => send(200, { "content-type": "text/html; charset=utf-8" }, page("慢页面", paragraphs())), 15_000);
      return;
    case "/big":
      return send(200, { "content-type": "text/html; charset=utf-8" }, page("超大页面", `<p>${"大".repeat(3_000_000)}</p>`));
    case "/binary":
      return send(200, { "content-type": "image/png" }, Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    case "/missing":
      return send(404, { "content-type": "text/html" }, "<html><body>not found</body></html>");
    case "/empty":
      return send(200, { "content-type": "text/html; charset=utf-8" }, "<html><body></body></html>");
    case "/thin":
      return send(200, { "content-type": "text/html; charset=utf-8" }, "<html><body><nav>首页 登录 关于</nav></body></html>");
    case "/flaky":
      if (!flakyState.served) {
        flakyState.served = true;
        return send(200, { "content-type": "text/html; charset=utf-8" }, page("第一次成功", paragraphs()));
      }
      return send(404, { "content-type": "text/html" }, "<html><body>gone</body></html>");
    case "/redirect-private":
      res.writeHead(302, { location: "http://127.0.0.1:3101/api/health" });
      return res.end();
    case "/redirect-private-html":
      res.writeHead(302, { location: "http://127.0.0.1:5180/grow/reading" });
      return res.end();
    case "/redirect-public":
      res.writeHead(302, { location: "https://example.com/" });
      return res.end();
    case "/redirect-loop":
      res.writeHead(302, { location: "/redirect-loop" });
      return res.end();
    default:
      return send(404, { "content-type": "text/plain" }, "nope");
  }
});
await new Promise((resolve) => server.listen(8093, "127.0.0.1", resolve));

// ---------- API ----------
async function request(path, { method = "GET", token, body } = {}) {
  const headers = {
    accept: "application/json", "x-app-id": "lighttick",
    "x-client-platform": "web", "x-lighttick-task-schema": "2",
  };
  if (body !== undefined) headers["content-type"] = "application/json";
  if (token) headers.authorization = `Bearer ${token}`;
  const response = await fetch(`${baseUrl}${path}`, {
    method, headers, body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, payload: await response.json().catch(() => ({})) };
}

const login = await request("/api/v1/auth/login", {
  method: "POST", body: { appId: "lighttick", account, password, clientType: "app" },
});
assert.equal(login.status, 200, "login failed");
const token = login.payload.data.accessToken;
const ARTICLES = "/api/v1/lighttick/reading/articles";
const created = [];

async function create(url, title, { optional = false } = {}) {
  const response = await request(ARTICLES, {
    method: "POST", token,
    body: { url, title, source: "边界验收", topic: "科技", summary: "边界用例" },
  });
  if (optional && response.status !== 200) return { rejected: response };
  assert.equal(response.status, 200, `create failed: ${JSON.stringify(response.payload)}`);
  created.push(response.payload.data.article.id);
  return response.payload.data.article;
}
const fetchContent = (id, body = {}) => request(`${ARTICLES}/${id}/content`, { method: "POST", token, body });

try {
  // 1. 鉴权 / 方法 / 不存在
  const noAuth = await request(`${ARTICLES}/x/content`, { method: "POST", body: {} });
  record("未登录抓正文应 401", { status: noAuth.status, code: noAuth.payload.code }, noAuth.status === 401);

  const a1 = await create(`http://127.0.0.1:8093/article?r=${runId}`, `边界-正常 ${runId}`);
  const wrongMethod = await request(`${ARTICLES}/${a1.id}/content`, { token });
  record("GET content 应 405", { status: wrongMethod.status }, wrongMethod.status === 405);

  const missingId = await fetchContent("00000000-0000-0000-0000-000000000000");
  record("不存在的文章应 404", { status: missingId.status, code: missingId.payload.code }, missingId.status === 404);
  const badId = await fetchContent("not-a-uuid");
  record("非法 id 应 400/404", { status: badId.status, code: badId.payload.code }, [400, 404].includes(badId.status));

  // 2. 成功 / 幂等 / force
  const first = await fetchContent(a1.id);
  const hitsAfterFirst = hits.get("/article");
  record("fixture 正文抓取成功", { status: first.status, kind: first.payload.data?.article?.body_kind, chars: first.payload.data?.fetched?.chars },
    first.status === 200 && first.payload.data.article.body_kind === "full");

  const second = await fetchContent(a1.id);
  record("已抓取时默认不重抓", { atSame: second.payload.data?.fetched?.at === first.payload.data?.fetched?.at, hits: hits.get("/article") },
    second.payload.data?.fetched?.at === first.payload.data?.fetched?.at && hits.get("/article") === hitsAfterFirst);

  const forced = await fetchContent(a1.id, { force: true });
  record("force 强制重抓", { status: forced.status, hits: hits.get("/article") },
    forced.status === 200 && hits.get("/article") === hitsAfterFirst + 1);

  const badForce = await fetchContent(a1.id, { force: "yes" });
  record("已有全文时 force 非布尔应 422", { status: badForce.status, code: badForce.payload.code },
    badForce.status === 422 && badForce.payload.code === "LIGHTTICK_PLAN_CONSTRAINT_FAILED");

  // 3. 内容类型与抓取失败
  const plain = await create(`http://127.0.0.1:8093/plain?r=${runId}`, `边界-plain ${runId}`);
  const plainFetched = await fetchContent(plain.id);
  record("text/plain 允许抓取", { status: plainFetched.status }, plainFetched.status === 200);

  for (const [name, path, expected] of [
    ["无 content-type", "/no-type", [422, "READING_FETCH_EMPTY"]],
    ["二进制响应", "/binary", [422, "READING_FETCH_EMPTY"]],
    ["原站 404", "/missing", [502, "READING_FETCH_FAILED"]],
    ["空页面", "/empty", [422, "READING_FETCH_EMPTY"]],
    ["只有导航", "/thin", [422, "READING_FETCH_EMPTY"]],
  ]) {
    const article = await create(`http://127.0.0.1:8093${path}?r=${runId}`, `边界-${name} ${runId}`);
    const result = await fetchContent(article.id);
    record(`${name} 应 ${expected[1]}`, { status: result.status, code: result.payload.code },
      result.status === expected[0] && result.payload.code === expected[1]);
  }

  // 4. 抓取失败不覆盖已有正文
  const flaky = await create(`http://127.0.0.1:8093/flaky?r=${runId}`, `边界-成功后失败 ${runId}`);
  const before = await fetchContent(flaky.id);
  const after = await fetchContent(flaky.id, { force: true });
  const kept = await request(`${ARTICLES}/${flaky.id}`, { token });
  record("force 重抓失败保留上一次正文", {
    before: before.status, after: after.status, code: after.payload.code, kind: kept.payload.data?.article?.body_kind,
  }, before.status === 200 && after.status === 502 && kept.payload.data?.article?.body_kind === "full" &&
    kept.payload.data?.article?.body === before.payload.data?.article?.body);

  // 5. 超时与超大页面
  const slow = await create(`http://127.0.0.1:8093/slow?r=${runId}`, `边界-超时 ${runId}`);
  const startedAt = Date.now();
  const slowResult = await fetchContent(slow.id);
  const elapsed = Date.now() - startedAt;
  record("12 秒超时应 FAILED 且不挂死", { status: slowResult.status, code: slowResult.payload.code, elapsed },
    slowResult.status === 502 && slowResult.payload.code === "READING_FETCH_FAILED" && elapsed < 20_000);

  const big = await create(`http://127.0.0.1:8093/big?r=${runId}`, `边界-超大 ${runId}`);
  const bigResult = await fetchContent(big.id);
  record("3MB 页面截到 2MB 内、正文截到 20 万字符", { status: bigResult.status, chars: bigResult.payload.data?.fetched?.chars },
    bigResult.status === 200 && bigResult.payload.data.fetched.chars <= 200_000);

  // 6. URL 协议 / 凭据 / 内网 / 非白名单端口（创建阶段拒绝也算通过）
  for (const [name, url] of [
    ["ftp 协议", "ftp://127.0.0.1:8093/article"],
    ["file 协议", "file:///etc/passwd"],
    ["javascript 伪协议", "javascript:alert(1)"],
    ["带用户名密码", "http://user:pass@127.0.0.1:8093/article"],
    ["同主机非白名单端口", "http://127.0.0.1:3101/api/health"],
    ["localhost 别名", "http://localhost:8093/article"],
    ["内网 10.x", "http://10.0.0.1/"],
    ["云元数据地址", "http://169.254.169.254/latest/meta-data/"],
  ]) {
    const article = await create(`${url}${url.includes("?") ? "&" : "?"}r=${runId}`, `边界-${name} ${runId}`, { optional: true });
    if (article.rejected) {
      record(`${name} 应 BLOCKED`, { status: article.rejected.status, code: article.rejected.payload.code, at: "create" },
        [400, 422].includes(article.rejected.status));
      continue;
    }
    const result = await fetchContent(article.id);
    record(`${name} 应 BLOCKED`, { status: result.status, code: result.payload.code },
      result.status === 422 && result.payload.code === "READING_FETCH_BLOCKED");
  }

  // 7. 重定向边界
  const redirectPrivate = await create(`http://127.0.0.1:8093/redirect-private-html?r=${runId}`, `边界-重定向内网 ${runId}`);
  const redirectPrivateResult = await fetchContent(redirectPrivate.id);
  record("重定向到内网 HTML 应 BLOCKED", { status: redirectPrivateResult.status, code: redirectPrivateResult.payload.code },
    redirectPrivateResult.status === 422 && redirectPrivateResult.payload.code === "READING_FETCH_BLOCKED");

  const redirectPublic = await create(`http://127.0.0.1:8093/redirect-public?r=${runId}`, `边界-重定向公网 ${runId}`);
  const redirectPublicResult = await fetchContent(redirectPublic.id);
  record("重定向到公网正常处理", { status: redirectPublicResult.status, code: redirectPublicResult.payload.code },
    [200, 422].includes(redirectPublicResult.status));

  const redirectLoop = await create(`http://127.0.0.1:8093/redirect-loop?r=${runId}`, `边界-重定向循环 ${runId}`);
  const redirectLoopResult = await fetchContent(redirectLoop.id);
  record("重定向循环应 FAILED 不挂死", { status: redirectLoopResult.status, code: redirectLoopResult.payload.code },
    redirectLoopResult.status === 502 && redirectLoopResult.payload.code === "READING_FETCH_FAILED");

  // 8. 详情字段
  const detail = await request(`${ARTICLES}/${a1.id}`, { token });
  record("详情返回 body_fetched_at", { fetchedAt: detail.payload.data?.article?.body_fetched_at },
    Boolean(detail.payload.data?.article?.body_fetched_at));
} finally {
  for (const id of created)
    await request(`${ARTICLES}/${id}`, { method: "DELETE", token }).catch(() => {});
  server.close();
  const failed = results.filter((item) => !item.ok);
  console.log(`\nSUMMARY total=${results.length} pass=${results.length - failed.length} fail=${failed.length}`);
  if (failed.length) {
    console.log("FAILED CASES:", failed.map((item) => item.name).join(" | "));
    process.exitCode = 1;
  }
}
