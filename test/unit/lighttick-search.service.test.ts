import test from "node:test";
import assert from "node:assert/strict";
import { LightTickSearchService, encodeCursor, decodeCursor } from "../../src/modules/lighttick/lighttick-search.service.ts";
import type { LightTickRepository } from "../../src/modules/lighttick/lighttick.repository.ts";
import type { LightTickSearchHit, LightTickTimelineItem, TimelineCursor } from "../../src/infrastructure/database/postgres/postgres-lighttick-search-store.ts";

type MockRepository = Pick<LightTickRepository, "searchRecords" | "searchGoals" | "searchTasks" | "searchArticles" | "searchCourses" | "listTimeline">;

const owner = { appId: "lighttick" as const, userId: "u-test" };

function buildRepo(overrides: Partial<MockRepository> = {}): MockRepository {
  return {
    searchRecords: async () => [],
    searchGoals: async () => [],
    searchTasks: async () => [],
    searchArticles: async () => [],
    searchCourses: async () => [],
    listTimeline: async () => [],
    ...overrides,
  };
}

function hit(partial: Partial<LightTickSearchHit> & Pick<LightTickSearchHit, "kind" | "id">): LightTickSearchHit {
  return {
    kind: partial.kind,
    id: partial.id,
    title: "title",
    updated_at: "2026-11-14T10:00:00.000Z",
    ...partial,
  };
}

test("search rejects empty or oversized q", async () => {
  const service = new LightTickSearchService(buildRepo() as LightTickRepository);
  await assert.rejects(service.search(owner, { q: "" }), /q must be 1-200/);
  await assert.rejects(service.search(owner, { q: "   " }), /q must be 1-200/);
  await assert.rejects(service.search(owner, { q: "x".repeat(201) }), /q must be 1-200/);
});

test("search rejects invalid scope values", async () => {
  const service = new LightTickSearchService(buildRepo() as LightTickRepository);
  await assert.rejects(service.search(owner, { q: "hello", scope: ["unknown" as never] }), /scope contains invalid kind/);
  await assert.rejects(service.search(owner, { q: "hello", scope: [] }), /scope must not be empty/);
});

test("search rejects invalid limit", async () => {
  const service = new LightTickSearchService(buildRepo() as LightTickRepository);
  await assert.rejects(service.search(owner, { q: "hello", limit: 0 }), /limit must be 1-50/);
  await assert.rejects(service.search(owner, { q: "hello", limit: 51 }), /limit must be 1-50/);
});

test("default search also covers articles and courses", async () => {
  const calls: string[] = [];
  const repo = buildRepo({
    searchArticles: async () => { calls.push("article"); return [hit({ kind: "article", id: "a1", updated_at: "2026-11-14T11:00:00.000Z" })]; },
    searchCourses: async () => { calls.push("course"); return [hit({ kind: "course", id: "c1", updated_at: "2026-11-14T10:30:00.000Z" })]; },
  });
  const service = new LightTickSearchService(repo as LightTickRepository);
  const result = await service.search(owner, { q: "汇报" });
  // 搜「汇报」这类词时，文章和课程也是内容，不能只搜记录/目标/行动。
  assert.deepEqual(calls, ["article", "course"]);
  assert.deepEqual(result.items.map(i => i.kind), ["article", "course"]);
});

test("search can be restricted to articles only", async () => {
  const calls: string[] = [];
  const repo = buildRepo({
    searchRecords: async () => { calls.push("record"); return []; },
    searchArticles: async () => { calls.push("article"); return [hit({ kind: "article", id: "a1" })]; },
  });
  const service = new LightTickSearchService(repo as LightTickRepository);
  const result = await service.search(owner, { q: "hello", scope: ["article"] });
  assert.deepEqual(calls, ["article"]);
  assert.equal(result.items.length, 1);
});

test("search fans out across all three kinds and merges by updated_at", async () => {
  const calls: string[] = [];
  const repo = buildRepo({
    searchRecords: async (_o, _q, _l) => { calls.push("record"); return [hit({ kind: "record", id: "r1", updated_at: "2026-11-14T09:00:00.000Z" })]; },
    searchGoals: async (_o, _q, _l) => { calls.push("goal"); return [hit({ kind: "goal", id: "g1", updated_at: "2026-11-14T10:00:00.000Z" })]; },
    searchTasks: async (_o, _q, _l) => { calls.push("task"); return [hit({ kind: "task", id: "t1", updated_at: "2026-11-14T08:00:00.000Z" })]; },
  });
  const service = new LightTickSearchService(repo as LightTickRepository);
  const result = await service.search(owner, { q: "hello" });
  assert.deepEqual(calls.sort(), ["goal", "record", "task"]);
  assert.deepEqual(result.items.map(i => i.id), ["g1", "r1", "t1"]);
  assert.equal(result.has_more, false);
});

test("search respects scope filter", async () => {
  const calls: string[] = [];
  const repo = buildRepo({
    searchGoals: async () => { calls.push("goal"); return [hit({ kind: "goal", id: "g1" })]; },
  });
  const service = new LightTickSearchService(repo as LightTickRepository);
  const result = await service.search(owner, { q: "hello", scope: ["goal"] });
  assert.deepEqual(calls, ["goal"]);
  assert.equal(result.items.length, 1);
});

test("search has_more flags when merged results exceed limit", async () => {
  const repo = buildRepo({
    searchRecords: async () => [hit({ kind: "record", id: "r1", updated_at: "2026-11-14T09:00:00.000Z" }), hit({ kind: "record", id: "r2", updated_at: "2026-11-14T08:00:00.000Z" })],
    searchGoals: async () => [hit({ kind: "goal", id: "g1", updated_at: "2026-11-14T10:00:00.000Z" })],
  });
  const service = new LightTickSearchService(repo as LightTickRepository);
  const result = await service.search(owner, { q: "hello", limit: 2 });
  assert.equal(result.items.length, 2);
  assert.equal(result.has_more, true);
});

test("timeline validates limit", async () => {
  const service = new LightTickSearchService(buildRepo() as LightTickRepository);
  await assert.rejects(service.timeline(owner, { limit: 0 }), /limit must be 1-100/);
  await assert.rejects(service.timeline(owner, { limit: 101 }), /limit must be 1-100/);
});

test("timeline returns items and next_cursor when hasMore", async () => {
  const items: LightTickTimelineItem[] = Array.from({ length: 4 }, (_, i) => ({
    occurred_at: `2026-11-14T10:0${3 - i}:00.000Z`,
    kind: "record" as const,
    id: `r${i}`,
    title: `t${i}`,
  }));
  const repo = buildRepo({
    listTimeline: async (_o, limit, _cursor) => items.slice(0, limit).map(item => ({
      ...item, cursor_occurred_at: item.occurred_at,
    })),
  });
  const service = new LightTickSearchService(repo as LightTickRepository);
  const page = await service.timeline(owner, { limit: 3 });
  assert.equal(page.items.length, 3);
  assert.deepEqual(page.items, items.slice(0, 3));
  assert.ok(page.next_cursor);
  const decoded = decodeCursor(page.next_cursor!);
  assert.equal(decoded.id, "r2");
});

test("timeline decodes cursor and forwards to repository", async () => {
  let seen: TimelineCursor | undefined;
  const repo = buildRepo({
    listTimeline: async (_o, _limit, cursor) => { seen = cursor; return []; },
  });
  const service = new LightTickSearchService(repo as LightTickRepository);
  const cursor = encodeCursor({ occurred_at: "2026-11-14T10:00:00.000Z", kind: "goal", id: "g-1" });
  await service.timeline(owner, { cursor });
  assert.deepEqual(seen, { occurred_at: "2026-11-14T10:00:00.000Z", kind: "goal", id: "g-1" });
});

test("timeline rejects malformed cursor", async () => {
  const service = new LightTickSearchService(buildRepo() as LightTickRepository);
  await assert.rejects(service.timeline(owner, { cursor: "not-base64url-json" }), /cursor is malformed/);
  await assert.rejects(service.timeline(owner, { cursor: Buffer.from(JSON.stringify({ occurred_at: "nope", kind: "record", id: "x" })).toString("base64url") }), /cursor is malformed/);
  await assert.rejects(service.timeline(owner, { cursor: Buffer.from(JSON.stringify({ occurred_at: "2026-11-14T10:00:00.000Z", kind: "weird", id: "x" })).toString("base64url") }), /cursor is malformed/);
});

test("encodeCursor/decodeCursor round-trips", () => {
  const original: TimelineCursor = { occurred_at: "2026-11-14T10:00:00.000Z", kind: "task", id: "t-42" };
  assert.deepEqual(decodeCursor(encodeCursor(original)), original);
});

test("timeline validates and forwards aggregate mode", async () => {
  const service = new LightTickSearchService(buildRepo() as LightTickRepository);
  await assert.rejects(service.timeline(owner, { aggregate: "bogus" }), /aggregate must be none or proposals/);

  let seen: unknown;
  const repo = buildRepo({
    listTimeline: async (_o, _limit, _cursor, _filter, aggregate) => {
      seen = aggregate;
      return [{
        occurred_at: "2026-12-10T04:00:00.000Z", cursor_occurred_at: "2026-12-10T04:00:00.000Z",
        kind: "proposal" as const, id: "prop-1:4", title: "撤销计划调整", resource_id: "prop-1",
        event: "undone" as const, actor: "user" as const,
        proposal: {
          proposal_id: "prop-1", state: "undone" as const, plan_id: "base-1", applied_plan_id: "applied-1",
          steps: [
            { event_id: "prop-1:1", occurred_at: "2026-12-10T02:00:00.000Z", event: "generated" as const, actor: "ai" as const, title: "生成调整提案" },
            { event_id: "prop-1:4", occurred_at: "2026-12-10T04:00:00.000Z", event: "undone" as const, actor: "user" as const, title: "撤销计划调整" },
          ],
        },
      }];
    },
  });
  const page = await new LightTickSearchService(repo as LightTickRepository).timeline(owner, { aggregate: "proposals" });
  assert.equal(seen, "proposals");
  assert.equal(page.items[0]?.proposal?.state, "undone", "聚合卡随行输出，state 取最新转变");
  assert.equal(page.items[0]?.proposal?.steps.length, 2);
});

// F4 筛选与搜索：范围校验、游标绑定、scope 透传

test("timeline validates kind, q, from/to and their combination", async () => {
  const service = new LightTickSearchService(buildRepo() as LightTickRepository);
  await assert.rejects(service.timeline(owner, { kind: "course" }), /kind must be record, goal, task, or proposal/);
  await assert.rejects(service.timeline(owner, { kind: "article" }), /kind must be record, goal, task, or proposal/);
  await assert.rejects(service.timeline(owner, { q: "x".repeat(101) }), /q must be at most 100 characters/);
  await assert.rejects(service.timeline(owner, { from: "2026-13-99" }), /from must be an RFC3339 instant or a YYYY-MM-DD date/);
  await assert.rejects(service.timeline(owner, { to: "not-a-date" }), /to must be an RFC3339 instant or a YYYY-MM-DD date/);
  await assert.rejects(service.timeline(owner, { from: "2026-12-05", to: "2026-12-04" }), /from must not be after to/);
  // 同一天的日期区间是合法的（含整天）
  await service.timeline(owner, { from: "2026-12-05", to: "2026-12-05" });
});

test("timeline normalizes and forwards the filter scope to the repository", async () => {
  let seen: unknown;
  const repo = buildRepo({
    listTimeline: async (_o, _limit, _cursor, _filter, _aggregate, scope) => { seen = scope; return []; },
  });
  const service = new LightTickSearchService(repo as LightTickRepository);
  await service.timeline(owner, { kind: "task", q: "  跑步  ", from: "2026-12-01", to: "2026-12-07" });
  assert.deepEqual(seen, { kind: "task", q: "跑步", from: "2026-12-01", to: "2026-12-07" });
  await service.timeline(owner, {});
  assert.deepEqual(seen, {});
});

test("timeline cursor is bound to the filter scope and rejects drift", async () => {
  const service = new LightTickSearchService(buildRepo() as LightTickRepository);
  const cursor = encodeCursor({
    occurred_at: "2026-12-05T10:00:00.000Z", kind: "record", id: "r-1",
    scope: { kind: "record", q: "跑步" },
  });
  await assert.rejects(service.timeline(owner, { cursor, kind: "record", q: "游泳" }), /same footprint filter/);
  await assert.rejects(service.timeline(owner, { cursor, kind: "record", q: "跑步", from: "2026-12-01" }), /same footprint filter/);
  await assert.rejects(service.timeline(owner, { cursor, kind: "goal", q: "跑步" }), /same footprint filter/);
  // 同范围翻页放行，且归一化后（q 去空白）视为同范围
  await service.timeline(owner, { cursor, kind: "record", q: "  跑步  " });
});

test("next_cursor carries the filter scope for consistent paging", async () => {
  const items = Array.from({ length: 2 }, (_, i) => ({
    occurred_at: `2026-12-05T10:0${1 - i}:00.000Z`,
    cursor_occurred_at: `2026-12-05T10:0${1 - i}:00.000Z`,
    kind: "record" as const,
    id: `r${i}`,
    title: `跑步记录${i}`,
  }));
  const repo = buildRepo({ listTimeline: async (_o, limit) => items.slice(0, limit) });
  const service = new LightTickSearchService(repo as LightTickRepository);
  const page = await service.timeline(owner, { limit: 1, kind: "record", q: "跑步" });
  const decoded = decodeCursor(page.next_cursor!);
  assert.deepEqual(decoded.scope, { kind: "record", q: "跑步" });
});

test("cursor with malformed scope is rejected", () => {
  const base = { occurred_at: "2026-12-05T10:00:00.000Z", kind: "record", id: "r-1" };
  assert.throws(() => decodeCursor(encodeCursor({ ...base, scope: { kind: "course" } } as TimelineCursor)), /cursor is malformed/);
  assert.throws(() => decodeCursor(encodeCursor({ ...base, scope: { q: "" } } as TimelineCursor)), /cursor is malformed/);
  assert.throws(() => decodeCursor(encodeCursor({ ...base, scope: { from: "nope" } } as TimelineCursor)), /cursor is malformed/);
  const ok = decodeCursor(encodeCursor({ ...base, scope: { from: "2026-12-01", to: "2026-12-07T23:59:59Z" } }));
  assert.deepEqual(ok.scope, { from: "2026-12-01", to: "2026-12-07T23:59:59Z" });
});

// L3 足迹 event 过滤：范围校验、游标绑定、scope 透传

test("timeline validates event and forwards it in the filter scope", async () => {
  let seen: unknown;
  const repo = buildRepo({
    listTimeline: async (_o, _limit, _cursor, _filter, _aggregate, scope) => { seen = scope; return []; },
  });
  const service = new LightTickSearchService(repo as LightTickRepository);
  await assert.rejects(service.timeline(owner, { event: "created" }), /event must be generated, confirmed, modified, undone, or applied/);
  await service.timeline(owner, { kind: "proposal", event: "generated", from: "2026-12-14", to: "2026-12-20" });
  assert.deepEqual(seen, { kind: "proposal", event: "generated", from: "2026-12-14", to: "2026-12-20" });
  await service.timeline(owner, { event: "" });
  assert.deepEqual(seen, {}, "空 event 省略");
});

test("timeline cursor binds event and rejects drift", async () => {
  const service = new LightTickSearchService(buildRepo() as LightTickRepository);
  const cursor = encodeCursor({
    occurred_at: "2026-12-15T10:00:00.000Z", kind: "proposal", id: "p-1:1",
    scope: { kind: "proposal", event: "generated" },
  });
  await assert.rejects(service.timeline(owner, { cursor, kind: "proposal", event: "undone" }), /same footprint filter/);
  await assert.rejects(service.timeline(owner, { cursor, kind: "proposal" }), /same footprint filter/);
  await service.timeline(owner, { cursor, kind: "proposal", event: "generated" });
  assert.throws(() => decodeCursor(encodeCursor({
    occurred_at: "2026-12-15T10:00:00.000Z", kind: "proposal", id: "p-1:1",
    scope: { event: "bogus" },
  } as unknown as TimelineCursor)), /cursor is malformed/);
});

test("next_cursor carries event for consistent paging", async () => {
  const items = [
    {
      occurred_at: "2026-12-15T10:00:00.000Z",
      cursor_occurred_at: "2026-12-15T10:00:00.000Z",
      kind: "proposal" as const,
      id: "p-1:1",
      title: "生成调整提案",
    },
    {
      occurred_at: "2026-12-15T09:00:00.000Z",
      cursor_occurred_at: "2026-12-15T09:00:00.000Z",
      kind: "proposal" as const,
      id: "p-2:1",
      title: "生成调整提案",
    },
  ];
  const repo = buildRepo({ listTimeline: async (_o, limit) => items.slice(0, limit) });
  const service = new LightTickSearchService(repo as LightTickRepository);
  const page = await service.timeline(owner, { limit: 1, kind: "proposal", event: "generated" });
  assert.deepEqual(decodeCursor(page.next_cursor!).scope, { kind: "proposal", event: "generated" });
});
