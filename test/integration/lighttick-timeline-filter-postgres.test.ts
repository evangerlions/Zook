import assert from "node:assert/strict";
import test from "node:test";
import { Pool } from "pg";
import { runPostgresMigrations } from "../../src/infrastructure/database/postgres/migrate.ts";
import { PostgresSearchStore, type TimelineScope, type TimelineCursor } from "../../src/infrastructure/database/postgres/postgres-lighttick-search-store.ts";
import { encodeCursor, decodeCursor } from "../../src/modules/lighttick/lighttick-search.service.ts";
import type { LightTickOwner, LightTickPlanRow } from "../../src/modules/lighttick/lighttick.types.ts";
import { PostgresLightTickRepository } from "../../src/infrastructure/database/postgres/postgres-lighttick-repository.ts";

const dsn = process.env.LIGHTTICK_TEST_DATABASE_URL;
if (!dsn || !["127.0.0.1", "localhost"].includes(new URL(dsn).hostname) || !new URL(dsn).pathname.startsWith("/grow_web_u1_"))
  throw Error("A disposable local LightTick test database is required.");

const owner: LightTickOwner = { appId: "lighttick", userId: "timeline-filter-alice" };

/**
 * F4 服务端筛选与搜索（真库语义，单测看不到的部分）：
 * 1. kind/q/from/to 在行级过滤真实生效，日期形态含整天、时刻形态含该点；
 * 2. 聚合卡（aggregate=proposals）与逐行共用同一套 q/日期谓词，锚定语义一致；
 * 3. 带 scope 的游标翻页与一次性全量同集：不重复、不丢失。
 */
test("timeline kind/q/from-to filters work with cursor paging and aggregate anchoring", async () => {
  await runPostgresMigrations({ connectionString: dsn, log: () => {} });
  const pool = new Pool({ connectionString: dsn });
  const store = new PostgresSearchStore((sql, values) => pool.query(sql, values));
  const repository = new PostgresLightTickRepository(pool);

  await pool.query("DELETE FROM zook_lighttick_execution_events WHERE id LIKE 'ev-%tl-filter%' OR aggregate_id LIKE 'tl-filter-%'");
  await pool.query("DELETE FROM zook_lighttick_change_proposals WHERE id LIKE 'tl-filter-%'");
  await pool.query("DELETE FROM zook_lighttick_plan_cycles WHERE id LIKE 'tl-filter-%'");
  await pool.query("DELETE FROM zook_lighttick_records WHERE user_id = $1", [owner.userId]);
  await pool.query("DELETE FROM zook_lighttick_tasks WHERE user_id = $1", [owner.userId]);
  await pool.query("DELETE FROM zook_lighttick_goals WHERE user_id = $1", [owner.userId]);

  // 记录 3 条：跑步主题 2 条（不同天）、无关 1 条；英文大小写混合验证大小写不敏感
  const record = (id: string, text: string, updatedAt: string) => pool.query(
    `INSERT INTO zook_lighttick_records (app_id,user_id,id,payload,record_date,version,updated_at)
     VALUES ($1,$2,$3,$4::jsonb,$5,1,$6)`,
    [owner.appId, owner.userId, id, JSON.stringify({ raw_text: text }), updatedAt.slice(0, 10), updatedAt]);
  await record("tl-filter-r1", "Morning Run 复盘", "2026-12-02T23:30:00.000Z");
  await record("tl-filter-r2", "跑步装备清单", "2026-12-05T10:00:00.000Z");
  await record("tl-filter-r3", "与跑步无关的一条记录", "2026-12-06T10:00:00.000Z");

  await pool.query(
    `INSERT INTO zook_lighttick_goals (id,app_id,user_id,title,status,version,created_at,updated_at)
     VALUES ($1,$2,$3,$4,'active',1,$5,$5)`,
    ["tl-filter-g1", owner.appId, owner.userId, "三个月跑完半马", "2026-12-04T10:00:00.000Z"]);

  await pool.query(
    `INSERT INTO zook_lighttick_tasks (id,app_id,user_id,goal_id,plan_id,lineage_id,title,status,estimated_minutes,notes,version,created_at,updated_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,'pending',30,$8,1,$9,$9)`,
    ["tl-filter-t1", owner.appId, owner.userId, "tl-filter-g1", "tl-filter-plan", "tl-filter-t1-lineage",
      "跑步前热身", "热身 10 分钟", "2026-12-03T10:00:00.000Z"]);

  // 提案一条：reason 含「跑步」，四步生命周期，撤销步 title 含「撤销」
  const planRow = (id: string, updatedAt: string): LightTickPlanRow =>
    ({ ...owner, id, goalId: "tl-filter-g1", granularity: "week", status: "active", source: "manual",
      periodStart: "2026-12-01", periodEnd: "2026-12-07", proposal: {}, version: 1, createdAt: updatedAt, updatedAt });
  const savePlan = (row: LightTickPlanRow) => repository.savePlan(row, {
    event: { ...owner, id: `ev-${row.id}`, aggregateType: "plan", aggregateId: row.id,
      eventType: "plan_seeded", aggregateVersion: 1, payload: {}, occurredAt: row.updatedAt, createdAt: row.updatedAt },
    change: { ...owner, entityType: "plan", entityId: row.id, entityVersion: 1, operation: "upsert",
      snapshot: { status: row.status }, changedAt: row.updatedAt },
  });
  await savePlan(planRow("tl-filter-base", "2026-12-01T02:00:00.000Z"));
  // 应用计划的 source 形如 proposal:<id>，聚合读模型据此认领「应用」步
  await savePlan({ ...planRow("tl-filter-applied", "2026-12-01T03:00:00.000Z"), source: "proposal:tl-filter-prop" });
  await repository.saveProposal({
    ...owner, id: "tl-filter-prop", planId: "tl-filter-base", basePlanVersion: 1, status: "undone",
    reason: "跑步计划换到下周", diff: [{ kind: "defer_task" }],
    impact: { applied_plan_id: "tl-filter-applied", ai_run_id: "lighttick_run_tl_filter" },
    expiresAt: "2027-01-01T00:00:00.000Z", decidedAt: "2026-12-08T03:00:00.000Z", version: 1,
    createdAt: "2026-12-08T02:00:00.000Z", updatedAt: "2026-12-08T04:00:00.000Z",
  });
  await repository.saveExecutionEvents([{ ...owner, id: "ev-tl-filter-undo", aggregateType: "proposal",
    aggregateId: "tl-filter-prop", eventType: "proposal_undone", aggregateVersion: 2,
    payload: { event: "undone", actor: "user" }, occurredAt: "2026-12-08T04:00:00.000Z", createdAt: "2026-12-08T04:00:00.000Z" }]);

  // —— 1. kind 过滤：每个 kind 只出自己的行，goal kind 同时含目标快照行 ——
  const kindRows = async (kind: string, aggregate: "none" | "proposals" = "none") =>
    store.listTimeline(owner, 20, undefined, "all", aggregate, { kind: kind as TimelineScope["kind"] });
  assert.deepEqual((await kindRows("record")).map(r => r.id), ["tl-filter-r3", "tl-filter-r2", "tl-filter-r1"]);
  assert.deepEqual((await kindRows("goal")).map(r => r.id), ["tl-filter-g1"]);
  assert.deepEqual((await kindRows("task")).map(r => r.id), ["tl-filter-t1"]);
  const proposalRows = await kindRows("proposal");
  assert.deepEqual(proposalRows.map(r => r.id), ["tl-filter-prop:4", "tl-filter-prop:3", "tl-filter-prop:2", "tl-filter-prop:1"],
    "逐行模式四步转变按时间倒序，留痕编号稳定");
  assert.ok(proposalRows.every(r => r.resource_id === "tl-filter-prop"));
  assert.deepEqual((await kindRows("proposal", "proposals")).map(r => r.id), ["tl-filter-prop:4"],
    "聚合模式 kind=proposal 只出一张卡，锚定最新转变");

  // —— 2. 关键词：大小写不敏感，命中标题或摘要（记录 raw_text 摘要、任务 notes、提案 reason）——
  const qRows = async (q: string, aggregate: "none" | "proposals" = "none") =>
    store.listTimeline(owner, 20, undefined, "all", aggregate, { q });
  assert.deepEqual((await qRows("morning run")).map(r => r.id), ["tl-filter-r1"], "大小写不敏感命中 raw_text");
  assert.deepEqual((await qRows("跑步")).map(r => r.id),
    ["tl-filter-prop:4", "tl-filter-prop:3", "tl-filter-prop:2", "tl-filter-prop:1",
      "tl-filter-r3", "tl-filter-r2", "tl-filter-t1"],
    "「跑步」命中 提案 reason×4 转变行（12-08）＋记录×2（含无关行的原文）＋任务标题，按时间倒序");
  const qCards = await qRows("跑步", "proposals");
  assert.deepEqual(qCards.filter(r => r.proposal).map(r => r.id), ["tl-filter-prop:4"],
    "聚合卡以 reason 命中时锚定最新转变，与逐行出同一提案");
  const undoOnly = await qRows("撤销", "proposals");
  assert.deepEqual(undoOnly.map(r => r.id), ["tl-filter-prop:4"], "只命中撤销步时卡锚定撤销步（留痕编号一致）");
  assert.deepEqual((await qRows("不存在的词")), []);

  // —— 3. 日期范围：YYYY-MM-DD 含整天（23:30 的行不丢），时刻形态含该点 ——
  const dayRows = async (from?: string, to?: string) =>
    store.listTimeline(owner, 20, undefined, "all", "none", { ...(from ? { from } : {}), ...(to ? { to } : {}) });
  assert.deepEqual((await dayRows("2026-12-02", "2026-12-02")).map(r => r.id), ["tl-filter-r1"],
    "from=to 同日是含整天：23:30 的记录必须在内");
  assert.deepEqual((await dayRows("2026-12-02T23:30:00.000Z", "2026-12-02T23:30:00.000Z")).map(r => r.id), ["tl-filter-r1"],
    "时刻形态 from/to 含该点本身");
  assert.deepEqual((await dayRows("2026-12-02T23:30:00.001Z", "2026-12-05T10:00:00.000Z")).map(r => r.id),
    ["tl-filter-r2", "tl-filter-g1", "tl-filter-t1"],
    "上界开区间只对日期形态成立；时刻形态含该点（目标 12-04、任务 12-03、记录 12-05 10:00:00.000 都在）");

  // —— 4. 带 scope 的游标翻页与一次性全量同集（不重复、不丢失）——
  const full = await qRows("跑步");
  const collected: string[] = [];
  let cursor: TimelineCursor | undefined;
  for (let page = 0; page < 10; page++) {
    const rows = await store.listTimeline(owner, 2, cursor, "all", "none", { q: "跑步" });
    collected.push(...rows.map(r => r.id));
    const last = rows.at(2 - 1);
    if (rows.length < 2 || !last) break;
    // 服务层 encode/decode 后传给 store 的是 TimelineCursor 对象；scope 随游标携带由服务层校验
    cursor = decodeCursor(encodeCursor({ occurred_at: last.cursor_occurred_at, kind: last.kind, id: last.id, scope: { q: "跑步" } }));
  }
  assert.deepEqual(collected, full.map(r => r.id), "limit=2 带 scope 翻页与全量同序同集");

  // —— 5. L3 event 过滤：逐行按转变类型命中；聚合卡锚定到匹配的转变（不是最新转变后再被过滤掉）——
  const eventRows = async (event: string, aggregate: "none" | "proposals" = "none", filter: "all" | "ai" | "mine" = "all") =>
    store.listTimeline(owner, 20, undefined, filter, aggregate, { kind: "proposal", event: event as TimelineScope["event"] });
  assert.deepEqual((await eventRows("generated")).map(r => r.id), ["tl-filter-prop:1"]);
  assert.deepEqual((await eventRows("confirmed")).map(r => r.id), ["tl-filter-prop:2"]);
  assert.deepEqual((await eventRows("applied")).map(r => r.id), ["tl-filter-prop:3"]);
  assert.deepEqual((await eventRows("undone")).map(r => r.id), ["tl-filter-prop:4"]);
  const generatedCards = await eventRows("generated", "proposals");
  assert.deepEqual(generatedCards.map(r => r.id), ["tl-filter-prop:1"],
    "聚合模式 event=generated 锚定生成步，不因提案后来撤销而丢失");
  assert.equal(generatedCards[0]?.proposal?.state, "undone", "state 仍反映提案当前生命周期（最新转变）");
  assert.equal(generatedCards[0]?.proposal?.steps.length, 4, "steps 仍保留全量转变");
  assert.deepEqual((await eventRows("generated", "proposals", "ai")).map(r => r.id), ["tl-filter-prop:1"],
    "AI 新提案＝event=generated 且 filter=ai");
  assert.deepEqual((await eventRows("confirmed", "proposals", "ai")), [],
    "接受者是用户，与 filter=ai 组合为空");
  assert.deepEqual((await eventRows("confirmed", "proposals", "mine")).map(r => r.id), ["tl-filter-prop:2"]);
  const scopedEvent = await store.listTimeline(owner, 20, undefined, "all", "none", {
    kind: "proposal", event: "generated", from: "2026-12-08", to: "2026-12-08" });
  assert.deepEqual(scopedEvent.map(r => r.id), ["tl-filter-prop:1"], "event 与日期范围组合仍只出生成步");
  const allWithEvent = await store.listTimeline(owner, 20, undefined, "all", "none", { event: "generated" });
  assert.deepEqual(allWithEvent.map(r => r.id), ["tl-filter-prop:1"], "非 proposal 行无 event 不命中");

  await pool.end();
});
