import test from "node:test";
import assert from "node:assert/strict";
import { ReadingService } from "../../src/modules/lighttick/reading/reading.service.ts";
import type { LightTickRepository } from "../../src/modules/lighttick/lighttick.repository.ts";

const owner = { appId: "lighttick" as const, userId: "alice" };
const now = "2026-11-30T03:00:00.000Z";
const longText = "这是抓回来的正文。".repeat(30);
const markdown = `## 正文小标题\n\n${longText}`;

function fakeRepository() {
  const articles: Array<Record<string, any>> = [];
  return {
    articles,
    async getProfile() { return { timezone: "Asia/Shanghai" }; },
    async findReadingArticleByUrlHash(_owner: unknown, urlHash: string) {
      return articles.find((row) => row.urlHash === urlHash);
    },
    async saveReadingArticle(row: Record<string, any>, expected?: number) {
      const index = articles.findIndex((item) => item.id === row.id);
      if (index < 0) { articles.push(row); return row; }
      if (expected !== undefined && articles[index]!.revision !== expected)
        throw Object.assign(new Error("conflict"), { code: "LIGHTTICK_VERSION_CONFLICT" });
      const saved = { ...row, revision: articles[index]!.revision + 1 };
      articles[index] = saved;
      return saved;
    },
    async getReadingArticle(_owner: unknown, id: string) { return articles.find((row) => row.id === id); },
    async listReadingArticles() { return [...articles]; },
    async listReadingStates() { return []; },
    async listReadingFeedback() { return []; },
    async listReadingGuides() { return []; },
  };
}

async function seed() {
  const repository = fakeRepository();
  let calls = 0;
  const reader = {
    async fetch(url: string) {
      calls += 1;
      return { text: longText, markdown, title: "标题", finalUrl: url, bytes: 2048 };
    },
  };
  const service = new ReadingService(
    repository as unknown as LightTickRepository,
    () => new Date(now),
    async () => {},
    reader,
  );
  const { article } = await service.create(owner, {
    url: "https://example.com/fetch-me", title: "待抓正文", source: "验收",
    topic: "科技", summary: "只有摘要", body: "", body_kind: "none",
  } as Record<string, unknown>);
  return { repository, service, article, calls: () => calls };
}

test("抓正文成功：存成全文并记录抓取时间，不改标题/主题", async () => {
  const { service, article, calls } = await seed();
  const result = await service.fetchContent(owner, article.id);
  assert.equal(calls(), 1);
  assert.equal(result.article.body_kind, "full");
  assert.equal(result.article.body_fetched_at, now);
  assert.equal(result.article.body_markdown, markdown);
  assert.ok(result.article.body.includes("抓回来的正文"));
  assert.equal(result.fetched.chars, result.article.body.length);
  assert.equal(result.article.title, "待抓正文");
  assert.equal(result.article.topic, "科技");
});

test("编辑文章信息保留已抓取排版，替换正文时清除旧排版", async () => {
  const { service, article } = await seed();
  const fetched = await service.fetchContent(owner, article.id);
  const updated = await service.update(owner, article.id, { base_version: fetched.article.revision, title: "修改标题" });
  assert.equal(updated.body_markdown, markdown);
  const replaced = await service.update(owner, article.id, { base_version: updated.revision, body: "手动替换正文" });
  assert.equal(replaced.body_markdown, undefined);
  assert.equal(replaced.body_fetched_at, null);
});

test("已有全文时默认不重抓；force=true 才重新抓", async () => {
  const { service, article, calls } = await seed();
  await service.fetchContent(owner, article.id);
  assert.equal(calls(), 1);
  await service.fetchContent(owner, article.id);
  assert.equal(calls(), 1, "有全文时不应再打原站");
  await service.fetchContent(owner, article.id, { force: true });
  assert.equal(calls(), 2);
});

test("抓不到正文如实 422，原摘要与正文类型保持不变", async () => {
  const repository = fakeRepository();
  const service = new ReadingService(
    repository as unknown as LightTickRepository,
    () => new Date(now),
    async () => {},
    { async fetch(url: string) { return { text: "首页", title: "", finalUrl: url, bytes: 10 }; } },
  );
  const { article } = await service.create(owner, {
    url: "https://example.com/thin", title: "薄页面", topic: "科技", summary: "摘要还在", body: "",
  } as Record<string, unknown>);
  await assert.rejects(
    () => service.fetchContent(owner, article.id),
    (error: any) => error?.code === "READING_FETCH_EMPTY",
  );
  const stored = repository.articles[0]!;
  assert.equal(stored.bodyKind, "none");
  assert.equal(stored.body, "");
  assert.equal(stored.summary, "摘要还在");
  assert.equal(stored.bodyFetchedAt, null);
});

test("force 只收布尔值", async () => {
  const { service, article } = await seed();
  await assert.rejects(
    () => service.fetchContent(owner, article.id, { force: "yes" }),
    (error: any) => error?.code === "LIGHTTICK_PLAN_CONSTRAINT_FAILED",
  );
});

test("已有全文时 force 传非布尔也要拒绝，不能静默返回缓存", async () => {
  const { service, article } = await seed();
  await service.fetchContent(owner, article.id);
  await assert.rejects(
    () => service.fetchContent(owner, article.id, { force: 1 }),
    (error: any) => error?.code === "LIGHTTICK_PLAN_CONSTRAINT_FAILED",
  );
});

test("重复收录时，如果旧文章只有链接、这次带回节选，就把正文补上", async () => {
  const { service } = await seed();
  const again = await service.create(owner, {
    url: "https://example.com/fetch-me", title: "待抓正文", topic: "科技", summary: "新摘要",
    body: "这是搜索上游带回的节选正文，足够长，可以让这篇从只有链接变成有正文。",
    body_kind: "excerpt",
  } as Record<string, unknown>);
  assert.equal(again.duplicate, true);
  assert.equal(again.article.body_kind, "excerpt");
  assert.match(again.article.body, /搜索上游带回的节选/);
});
