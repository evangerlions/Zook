import test from "node:test";
import assert from "node:assert/strict";
import {
  ReadingDiscoveryService, ReadingSearchClient, defaultReadingDiscoveryConfig,
  parseReadingDiscoveryConfig, projectReadingSearchResults,
  type ReadingSearchResult,
} from "../../src/modules/lighttick/reading/reading-discovery.service.ts";
import { LIGHTTICK_AI_SCENES } from "../../src/modules/lighttick/ai/lighttick-ai-scenes.ts";
import { ApplicationError } from "../../src/shared/errors.ts";

const owner = { appId: "lighttick" as const, userId: "alice" };

const results: ReadingSearchResult[] = [
  { title: "文章一", url: "https://example.com/a", snippet: "第一篇的搜索摘要", excerpt: "第一篇正文开头……", publishedAt: "2026-11-20" },
  { title: "文章二", url: "https://example.org/b", snippet: "第二篇的搜索摘要", excerpt: "", publishedAt: null },
  { title: "文章三", url: "https://example.net/c", snippet: "第三篇的搜索摘要", excerpt: "第三篇正文开头……", publishedAt: null },
];

function service(options: {
  search?: (query: string, limit: number) => Promise<ReadingSearchResult[]>;
  llmText?: string | (() => never);
  access?: boolean;
} = {}) {
  const calls: { query?: string; limit?: number } = {};
  const fakeClient = {
    async search(query: string, limit: number) {
      calls.query = query; calls.limit = limit;
      return options.search ? options.search(query, limit) : results;
    },
  };
  const llm = {
    async complete() {
      if (typeof options.llmText === "function") options.llmText();
      return { text: options.llmText ?? JSON.stringify({ candidates: [
        { index: 2, summary: "第二篇的中文摘要", topic: "科技", reason: "贴合查询" },
        { index: 1, summary: "第一篇的中文摘要", topic: "心理", reason: "值得读" },
      ] }) } as never;
    },
  };
  const instance = new ReadingDiscoveryService(
    llm as never,
    async () => LIGHTTICK_AI_SCENES.reading_discovery,
    async () => options.access === false ? undefined : { config: { ...defaultReadingDiscoveryConfig, enabled: true }, key: "test-key" },
    () => fakeClient as never,
    () => new Date("2026-11-29T12:00:00Z"),
  );
  return { instance, calls };
}

test("query 与 topic 校验：空查询与超长都拒绝", async () => {
  const { instance } = service();
  await assert.rejects(() => instance.discover(owner, {}), (error: unknown) => error instanceof ApplicationError && error.statusCode === 422);
  await assert.rejects(() => instance.discover(owner, { query: "x".repeat(129) }), (error: unknown) => error instanceof ApplicationError && error.statusCode === 422);
  await assert.rejects(() => instance.discover(owner, { query: "科技", topic: "y".repeat(41) }), (error: unknown) => error instanceof ApplicationError && error.statusCode === 422);
});

test("未配置搜索上游时如实 503，不假装搜过", async () => {
  const { instance } = service({ access: false });
  await assert.rejects(() => instance.discover(owner, { query: "最近科技热门" }), (error: unknown) =>
    error instanceof ApplicationError && error.statusCode === 503 && error.code === "READING_DISCOVERY_UNAVAILABLE");
});

test("指定来源时向上游传递 site 范围并拒绝不属于该域的候选", async () => {
  const { instance, calls } = service({ llmText: JSON.stringify({ candidates: [{ index: 1, summary: "摘要", topic: "科技", reason: "相关" }] }) });
  const result = await instance.discover(owner, { query: "学习", source_domain: "EXAMPLE.COM" });
  assert.equal(calls.query, "学习 site:example.com");
  assert.equal(result.source_domain, "example.com");
  assert.deepEqual(result.candidates.map(article => article.url), ["https://example.com/a"]);
  const empty = await instance.discover(owner, { query: "学习", source_domain: "no-matches.org" });
  assert.equal(empty.search_status, "no_matches");
  await assert.rejects(() => instance.discover(owner, { query: "学习", source_domain: "org.net OR site:example.com" }), { statusCode: 422 });
});

test("搜索上游失败 → 502，不产出假候选", async () => {
  const { instance } = service({ search: async () => { throw new Error("upstream down"); } });
  await assert.rejects(() => instance.discover(owner, { query: "科技" }), (error: unknown) =>
    error instanceof ApplicationError && error.statusCode === 502 && error.code === "READING_DISCOVERY_UPSTREAM_FAILED");
});

test("AI 筛选成功：URL/标题只能来自搜索结果，顺序按 AI 排序", async () => {
  const { instance, calls } = service();
  const result = await instance.discover(owner, { query: "最近热门", topic: "科技" });
  assert.equal(result.basis, "ai_curated");
  assert.equal(result.query_used, "最近热门 科技");
  assert.equal(calls.query, "最近热门 科技");
  assert.equal(result.searched_at, "2026-11-29T12:00:00.000Z");
  assert.deepEqual(result.candidates.map((row) => row.url), ["https://example.org/b", "https://example.com/a"]);
  assert.equal(result.candidates[0]!.title, "文章二");
  assert.equal(result.candidates[0]!.source, "example.org");
  assert.equal(result.candidates[0]!.summary, "第二篇的中文摘要");
  assert.equal(result.candidates[0]!.published_at, null);
  assert.equal(result.candidates[1]!.published_at, "2026-11-20");
  // 候选必须带上游节选，前端收录时才有正文可存；没给就如实为空。
  assert.equal(result.candidates[0]!.excerpt, "", "文章二上游没给正文，候选节选必须为空");
  assert.equal(result.candidates[1]!.excerpt, "第一篇正文开头……");
});

test("候选节选截到 2000 字，search_only 降级也带节选", async () => {
  const { instance } = service({
    search: async () => [{ title: "长文", url: "https://example.com/long", snippet: "摘要", excerpt: "字".repeat(3_000), publishedAt: null }],
    llmText: () => { throw new Error("down"); },
  });
  const result = await instance.discover(owner, { query: "科技" });
  assert.equal(result.basis, "search_only");
  assert.equal([...result.candidates[0]!.excerpt].length, 2_000);
});

test("AI 失败 → search_only：原始摘要如实回传，reason 为空", async () => {
  const { instance } = service({ llmText: () => { throw new Error("LLM_PROVIDER_REQUEST_FAILED"); } });
  const result = await instance.discover(owner, { query: "科技", topic: "科技" });
  assert.equal(result.basis, "search_only");
  assert.equal(result.query_used, "科技");
  assert.equal(result.candidates.length, 3);
  assert.equal(result.candidates[0]!.summary, "第一篇的搜索摘要");
  assert.equal(result.candidates[0]!.reason, "");
  assert.equal(result.candidates[0]!.topic, "科技");
});

test("AI 引用越界序号 → 整包降级 search_only，不透传可疑结果", async () => {
  const { instance } = service({ llmText: JSON.stringify({ candidates: [{ index: 9, summary: "编的", topic: "科技", reason: "编的" }] }) });
  const result = await instance.discover(owner, { query: "科技" });
  assert.equal(result.basis, "search_only");
});

test("AI 判定没有值得读的 → ai_curated 空清单，不回落原始结果", async () => {
  const { instance } = service({ llmText: JSON.stringify({ candidates: [] }) });
  const result = await instance.discover(owner, { query: "科技" });
  assert.equal(result.basis, "ai_curated");
  assert.deepEqual(result.candidates, []);
});

test("搜索零结果 → 空候选，basis=search_only", async () => {
  const { instance } = service({ search: async () => [] });
  const result = await instance.discover(owner, { query: "冷门主题" });
  assert.equal(result.basis, "search_only");
  assert.deepEqual(result.candidates, []);
});

test("配置解析：默认关闭；非法 secretRef/baseUrl/限额拒绝", () => {
  assert.equal(defaultReadingDiscoveryConfig.enabled, false);
  assert.throws(() => parseReadingDiscoveryConfig({ ...defaultReadingDiscoveryConfig, secretRef: "plain-key" }), ApplicationError);
  assert.throws(() => parseReadingDiscoveryConfig({ ...defaultReadingDiscoveryConfig, baseUrl: "https://user:pass@example.com" }), ApplicationError);
  assert.throws(() => parseReadingDiscoveryConfig({ ...defaultReadingDiscoveryConfig, baseUrl: "https://example.com/path" }), ApplicationError);
  assert.throws(() => parseReadingDiscoveryConfig({ ...defaultReadingDiscoveryConfig, maxResults: 99 }), ApplicationError);
  const local = parseReadingDiscoveryConfig({ ...defaultReadingDiscoveryConfig, enabled: true, baseUrl: "http://127.0.0.1:8091/" });
  assert.equal(local.baseUrl, "http://127.0.0.1:8091");
  assert.equal(local.enabled, true);
});

test("搜索响应投影：去重、丢非法链接、截断摘要", () => {
  const projected = projectReadingSearchResults({ results: [
    { title: "A", url: "https://example.com/a#frag", snippet: "s1", content: "正文".repeat(3_000) },
    { title: "A2", url: "https://example.com/a", snippet: "s2" },
    { title: "B", url: "javascript:alert(1)", snippet: "s3" },
    { title: "C", url: "https://example.com/c", snippet: "x".repeat(900), summary: "优先用 summary" },
  ] }, 8);
  assert.equal(projected.length, 2);
  assert.equal(projected[0]!.url, "https://example.com/a");
  assert.equal([...projected[0]!.excerpt].length, 4_000, "正文节选按 4000 字截断，不整段透传");
  assert.equal(projected[1]!.snippet, "优先用 summary");
  assert.equal(projected[1]!.excerpt, "", "上游没给正文时如实为空，不拿摘要冒充节选");
  assert.throws(() => projectReadingSearchResults({ nope: true }, 8));
});

test("搜索客户端：请求体与鉴权头正确，上游非 200 抛错", async () => {
  const seen: { url?: string; init?: RequestInit } = {};
  const client = new ReadingSearchClient("http://127.0.0.1:8091", (async (url: string | URL | Request, init?: RequestInit) => {
    seen.url = String(url); seen.init = init;
    return new Response(JSON.stringify({ results: [{ title: "T", url: "https://example.com/t", snippet: "s" }] }), { status: 200 });
  }) as typeof fetch);
  const rows = await client.search("科技", 5, "k", AbortSignal.timeout(1000));
  assert.equal(seen.url, "http://127.0.0.1:8091/v1/tools/search");
  assert.equal((seen.init!.headers as Record<string, string>).Authorization, "Bearer k");
  // 收录要存节选、导读要读节选，所以必须向上游要正文。
  assert.deepEqual(JSON.parse(String(seen.init!.body)), { query: "科技", count: 5, need_content: true });
  assert.equal(rows.length, 1);
  const failing = new ReadingSearchClient("http://127.0.0.1:8091", (async () => new Response("no", { status: 500 })) as typeof fetch);
  await assert.rejects(() => failing.search("科技", 5, "k", AbortSignal.timeout(1000)));
});
