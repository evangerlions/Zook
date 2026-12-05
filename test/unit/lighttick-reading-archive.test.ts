import test from "node:test";
import assert from "node:assert/strict";
import { ReadingService, urlHashOf } from "../../src/modules/lighttick/reading/reading.service.ts";
import type { LightTickRepository } from "../../src/modules/lighttick/lighttick.repository.ts";

const owner = { appId: "lighttick" as const, userId: "alice" };

/** 归档 / 在读筛选 / 换一篇这三件事都落在「列表口径 + 今日选文」上，用内存仓库锁行为最直接。 */
function fakeRepository() {
  const articles: Array<Record<string, any>> = [];
  const states = new Map<string, Record<string, any>>();
  const daily: Array<Record<string, any>> = [];
  return {
    articles,
    states,
    daily,
    async getProfile() { return { timezone: "Asia/Shanghai" }; },
    async findReadingArticleByUrlHash(_owner: unknown, urlHash: string) {
      return articles.find((row) => row.urlHash === urlHash);
    },
    async saveReadingArticle(row: Record<string, any>) {
      const index = articles.findIndex((item) => item.id === row.id);
      if (index >= 0) articles[index] = row;
      else articles.push(row);
      return row;
    },
    async listReadingArticles() { return [...articles]; },
    async listReadingStates() { return [...states.values()]; },
    async listReadingFeedback() { return []; },
    async listReadingGuides() { return []; },
    async getReadingArticle(_owner: unknown, id: string) { return articles.find((row) => row.id === id); },
    async getReadingState(_owner: unknown, articleId: string) { return states.get(articleId); },
    async saveReadingState(row: Record<string, any>, base?: number) {
      const saved = { ...row, revision: (base ?? 0) + 1 };
      states.set(row.articleId, saved);
      return saved;
    },
    async listReadingDaily(_owner: unknown, businessDate: string) {
      return daily.filter((row) => row.businessDate === businessDate)
        .sort((a, b) => a.ordinal - b.ordinal);
    },
    async listReadingDailySince(_owner: unknown, from: string) {
      return daily.filter((row) => row.businessDate >= from);
    },
    async saveReadingDaily(rows: Array<Record<string, any>>) { daily.push(...rows); },
    async replaceReadingDaily(
      _owner: unknown, businessDate: string, ordinal: number, articleId: string, reason: string,
    ) {
      const row = daily.find((item) => item.businessDate === businessDate && item.ordinal === ordinal);
      if (!row) throw new Error("daily pick missing");
      row.articleId = articleId;
      row.reason = reason;
      return row;
    },
  };
}

async function seed(count: number, clock: () => Date) {
  const repository = fakeRepository();
  const service = new ReadingService(repository as unknown as LightTickRepository, clock);
  for (let index = 0; index < count; index += 1) {
    await service.create(owner, {
      url: `https://example.com/article-${index}`,
      title: `文章 ${index}`,
      source: "手动",
      topic: index % 2 === 0 ? "心理" : "科技",
      summary: "摘要",
      body: "正文",
      body_kind: "full",
    } as Record<string, unknown>);
  }
  return { repository, service };
}

test("归档：默认列表看不到，选「已归档」才看得到，取消归档后回到默认列表", async () => {
  const clock = () => new Date("2026-11-20T02:00:00.000Z");
  const { service } = await seed(3, clock);
  const before = await service.list(owner, {});
  const target = before.items[0]!.id;

  const archived = await service.update(owner, target, { base_version: 1, archived: true });
  assert.ok(archived.archived_at, "归档后 archived_at 必须有值");
  assert.equal((await service.list(owner, {})).items.length, 2, "默认「全部」不应含归档");
  assert.equal((await service.list(owner, { filter: "unread" })).items.length, 2, "未读也不应含归档");

  const archivedOnly = await service.list(owner, { filter: "archived" });
  assert.deepEqual(archivedOnly.items.map((item: any) => item.id), [target]);
  assert.ok(archivedOnly.items[0]!.archived_at);

  const restored = await service.update(owner, target, { base_version: 2, archived: false });
  assert.equal(restored.archived_at, null);
  assert.equal((await service.list(owner, {})).items.length, 3);
  assert.equal((await service.list(owner, { filter: "archived" })).items.length, 0);
});

test("归档参数只收布尔值，传字符串按 422 拒绝", async () => {
  const clock = () => new Date("2026-11-20T02:00:00.000Z");
  const { service } = await seed(1, clock);
  const target = (await service.list(owner, {})).items[0]!.id;
  await assert.rejects(
    () => service.update(owner, target, { base_version: 1, archived: "yes" }),
    (error: any) => error?.code === "LIGHTTICK_PLAN_CONSTRAINT_FAILED",
  );
});

test("filter=reading 只返回有进度且没读完的文章", async () => {
  const clock = () => new Date("2026-11-20T02:00:00.000Z");
  const { service } = await seed(3, clock);
  const ids = (await service.list(owner, {})).items.map((item: any) => item.id);
  await service.saveState(owner, ids[0]!, { base_version: 0, position_ratio: 40 });
  await service.saveState(owner, ids[1]!, { base_version: 0, position_ratio: 100, completed: true });

  const reading = await service.list(owner, { filter: "reading" });
  assert.deepEqual(reading.items.map((item: any) => item.id), [ids[0]]);
  assert.equal((await service.list(owner, { filter: "read" })).items.length, 1);
});

test("换一篇：只换指定那条，不重复当天另外两条，理由带「换一篇」", async () => {
  const clock = () => new Date("2026-11-20T02:00:00.000Z");
  const { service } = await seed(8, clock);
  const before = await service.daily(owner);
  assert.equal(before.items.length, 3);

  const oldIds = before.items.map((item) => item.id);
  const after = await service.replaceDaily(owner, { ordinal: 2 });
  assert.equal(after.items.length, 3);
  const replaced = after.items.find((item) => item.ordinal === 2)!;
  assert.notEqual(replaced.id, oldIds[1], "换出来的必须不是原来那篇");
  assert.ok(!after.items.some((item) => item.ordinal !== 2 && item.id === replaced.id), "不能和当天另两条撞车");
  assert.match(String(replaced.reason), /^换一篇/);

  const again = await service.daily(owner);
  assert.deepEqual(again.items.map((item) => item.id), after.items.map((item) => item.id),
    "换完再读今日应拿到同一组");
});

test("换一篇：池子空了如实 409，且不改动当天选文", async () => {
  const clock = () => new Date("2026-11-20T02:00:00.000Z");
  const { service } = await seed(3, clock);
  const before = await service.daily(owner);
  assert.equal(before.items.length, 3, "三篇正好占满当天");

  await assert.rejects(
    () => service.replaceDaily(owner, { ordinal: 1 }),
    (error: any) => error?.code === "READING_DAILY_NO_CANDIDATE",
  );
  const after = await service.daily(owner);
  assert.deepEqual(after.items.map((item) => item.id), before.items.map((item) => item.id));
});

test("换一篇：ordinal 超范围或当天没有这条时拒绝", async () => {
  const clock = () => new Date("2026-11-20T02:00:00.000Z");
  const { service } = await seed(5, clock);
  await assert.rejects(
    () => service.replaceDaily(owner, { ordinal: 4 }),
    (error: any) => error?.code === "REQ_FIELD_INVALID",
  );
  await assert.rejects(
    () => service.replaceDaily(owner, { ordinal: 1 }),
    (error: any) => error?.code === "LIGHTTICK_RESOURCE_NOT_FOUND",
  );
});

test("归档文章不参与今日选文", async () => {
  const clock = () => new Date("2026-11-20T02:00:00.000Z");
  const { service } = await seed(4, clock);
  const ids = (await service.list(owner, {})).items.map((item: any) => item.id);
  for (const id of ids.slice(0, 2))
    await service.update(owner, id, { base_version: 1, archived: true });

  const daily = await service.daily(owner);
  assert.equal(daily.items.length, 2, "只剩两篇可推");
  assert.equal(daily.shortfall, 1);
  for (const item of daily.items) assert.ok(!ids.slice(0, 2).includes(item.id));
});
