import test from "node:test";
import assert from "node:assert/strict";
import { ReadingService, urlHashOf } from "../../src/modules/lighttick/reading/reading.service.ts";
import type { LightTickRepository } from "../../src/modules/lighttick/lighttick.repository.ts";

const owner = { appId: "lighttick" as const, userId: "alice" };

/** 只实现列表/状态用到的那几个方法：整包 mock 比接真仓库更能锁住这个接口的行为。 */
function fakeRepository() {
  const articles: Array<Record<string, any>> = [];
  const states = new Map<string, Record<string, any>>();
  return {
    articles,
    states,
    async getProfile() { return { timezone: "Asia/Shanghai" }; },
    async findReadingArticleByUrlHash(_owner: unknown, urlHash: string) {
      return articles.find((row) => row.urlHash === urlHash);
    },
    async saveReadingArticle(row: Record<string, any>) { articles.push(row); return row; },
    async listReadingArticles() { return [...articles]; },
    async listReadingStates() { return [...states.values()]; },
    async listReadingFeedback() { return []; },
    async listReadingGuides() { return []; },
    async getReadingArticle(_owner: unknown, id: string) { return articles.find((row) => row.id === id); },
    async getReadingState(_owner: unknown, articleId: string) { return states.get(articleId); },
    async saveReadingState(row: Record<string, any>) { states.set(row.articleId, row); return row; },
  };
}

async function seed(clock: () => Date) {
  const repository = fakeRepository();
  const service = new ReadingService(repository as unknown as LightTickRepository, clock);
  for (const [index, url] of [
    "https://example.com/old",
    "https://example.com/mid",
    "https://example.com/new",
  ].entries()) {
    await service.create(owner, {
      url,
      title: `文章 ${index}`,
      source: "手动",
      language: "zh",
      topic: index === 0 ? "科技" : "心理",
      summary: "摘要",
      body: "正文",
      body_kind: "full",
    } as Record<string, unknown>);
  }
  return { repository, service };
}

test("文章列表带 last_read_at：没保存过进度为 null，保存后是状态时间", async () => {
  let now = new Date("2026-11-20T02:00:00.000Z");
  const { service } = await seed(() => now);
  const list = await service.list(owner, {});
  assert.equal(list.items.length, 3);
  assert.equal(list.has_more, false);
  for (const item of list.items) assert.equal(item.last_read_at, null, "从没打开过就没有阅读时间");

  const target = list.items[0]!.id;
  now = new Date("2026-11-28T09:30:00.000Z");
  await service.saveState(owner, target, { base_version: 0, position_ratio: 42, position_anchor: "" });
  const read = (await service.list(owner, {})).items.find((item) => item.id === target)!;
  assert.equal(read.last_read_at, "2026-11-28T09:30:00.000Z");
  assert.equal(read.position_ratio, 42);
});

test("文章列表按收录时间与最近阅读时间筛选，并限制返回条数", async () => {
  const { repository, service } = await seed(() => new Date("2026-11-29T00:00:00.000Z"));
  const byUrl = (url: string) => repository.articles.find((row) => row.url === url)!;
  byUrl("https://example.com/old").createdAt = "2026-09-10T00:00:00.000Z";
  byUrl("https://example.com/mid").createdAt = "2026-11-05T00:00:00.000Z";
  byUrl("https://example.com/new").createdAt = "2026-11-27T00:00:00.000Z";
  for (const row of repository.articles) assert.equal(row.urlHash, urlHashOf(row.url));

  const recent = await service.list(owner, { createdFrom: "2026-11-01" });
  assert.equal(recent.total, 2, "9 月那篇被收录时间挡住");
  assert.deepEqual(recent.items.map((item) => item.title).sort(), ["文章 1", "文章 2"]);

  const limited = await service.list(owner, { limit: 2 });
  assert.equal(limited.items.length, 2);
  assert.equal(limited.total, 3, "total 报过滤后的全量，不是本页条数");
  assert.equal(limited.has_more, true);

  await service.saveState(owner, recent.items[0]!.id, { base_version: 0, position_ratio: 30 });
  const sinceRead = await service.list(owner, { readSince: "2026-11-28" });
  assert.equal(sinceRead.total, 1, "只有刚保存过进度的那篇算最近阅读");
  assert.equal(sinceRead.items[0]!.id, recent.items[0]!.id);
});

test("文章列表 offset 翻页：页与页不重叠，末页 has_more 变为 false", async () => {
  const { service } = await seed(() => new Date("2026-11-29T00:00:00.000Z"));
  const first = await service.list(owner, { limit: 2, offset: 0 });
  const second = await service.list(owner, { limit: 2, offset: 2 });
  assert.equal(first.items.length, 2);
  assert.equal(second.items.length, 1);
  assert.equal(first.total, 3);
  assert.equal(second.total, 3);
  assert.equal(first.has_more, true);
  assert.equal(second.has_more, false);
  const ids = new Set([...first.items, ...second.items].map((item) => item.id));
  assert.equal(ids.size, 3, "两页合起来正好三篇，没有重复");
});
