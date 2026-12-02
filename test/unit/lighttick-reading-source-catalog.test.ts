import assert from "node:assert/strict";
import { test } from "node:test";
import { ReadingSourceCatalog, readSourceFeed, readingSources } from "../../src/modules/lighttick/reading/reading-source-catalog.ts";
import { ReadingDiscoveryService, type ReadingDiscoveryEvent } from "../../src/modules/lighttick/reading/reading-discovery.service.ts";
import { LIGHTTICK_AI_SCENES } from "../../src/modules/lighttick/ai/lighttick-ai-scenes.ts";

const clock = () => Date.parse("2026-12-01T00:00:00Z");
const offline = async () => new Response(null, { status: 502 });
const owner = { appId: "lighttick", userId: "reader" } as const;

test("all five shortcuts have real source matches even while publisher feeds are offline", async () => {
  const catalog = new ReadingSourceCatalog(offline, clock);
  for (const query of ["最近科技热门", "心理与情绪", "社会观察", "认知与学习", "自我成长"]) {
    const results = await catalog.find(query, "", false);
    assert(results.length >= 2, query);
    assert(results.every(item => readingSources.some(source => new URL(item.url).hostname.endsWith(source.domain))));
  }
  assert.deepEqual(await catalog.find("unlikely-text-8573", "", false), []);
  const scoped = await catalog.find("认知与学习", "sspai.com", false);
  assert.deepEqual(scoped.map(item => item.url), ["https://sspai.com/post/84626"]);
});

test("fresh feeds are bounded to their configured publisher and are cached between searches", async () => {
  const body = `<rss><channel>
    <item><title>新文章 &amp; 测试</title><link>https://sspai.com/post/90000</link><pubDate>Mon, 30 Nov 2026 13:00:00 GMT</pubDate><description><![CDATA[<p>介绍内容</p>]]></description></item>
    <item><title>站外数据</title><link>https://sspai.com.evil.example/article</link></item>
    </channel></rss>`;
  const selected = { domain: "sspai.com", name: "少数派", language: "zh" as const, topics: [] };
  const articles = readSourceFeed(body, selected);
  assert.equal(articles.length, 1);
  assert.equal(articles[0]!.title, "新文章 & 测试");
  assert.equal(articles[0]!.snippet, "介绍内容");
  assert.deepEqual(readSourceFeed("<!DOCTYPE test>" + body, selected), []);
  let calls = 0;
  const catalog = new ReadingSourceCatalog(async () => { calls++; return new Response(body); }, clock);
  const recommended = await catalog.find("", "sspai.com", true);
  assert.equal(recommended[0]!.url, "https://sspai.com/post/90000");
  await catalog.find("", "sspai.com", true);
  assert.equal(calls, 1);
});

test("search reports candidate count before AI, and keeps known matches if AI selects none", async () => {
  const service = new ReadingDiscoveryService(
    { complete: async () => ({ text: '{"candidates":[]}' }) as never },
    async () => LIGHTTICK_AI_SCENES.reading_discovery,
    async () => undefined, undefined, () => new Date(clock()), new ReadingSourceCatalog(offline, clock),
  );
  const events: ReadingDiscoveryEvent[] = [];
  for await (const event of service.discoverStream(owner, { query: "认知与学习" })) events.push(event);
  assert.deepEqual(events.slice(0, 2), [
    { type: "progress", stage: "searching" },
    { type: "progress", stage: "screening", candidate_count: 3 },
  ]);
  const last = events[2];
  assert(last?.type === "result");
  assert.equal(last.result.search_status, "source_matches");
  assert.equal(last.result.coverage, "selected_sources");
  assert.equal(last.result.candidates.length, 3);
  const recommended = [];
  for await (const event of service.discoverStream(owner, { mode: "recommendations" })) recommended.push(event);
  assert.equal(recommended.length, 2);
  assert(recommended[1]?.type === "result" && recommended[1].result.origin === "recommendations");
});
