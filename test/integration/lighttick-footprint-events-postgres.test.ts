import assert from "node:assert/strict";
import test from "node:test";
import { Pool } from "pg";
import { runPostgresMigrations } from "../../src/infrastructure/database/postgres/migrate.ts";
import { PostgresLightTickRepository } from "../../src/infrastructure/database/postgres/postgres-lighttick-repository.ts";
import { buildDefaultSeed } from "../../src/infrastructure/database/prisma/default-seed.ts";
import type { LightTickTimelinePage } from "../../src/modules/lighttick/lighttick-search.service.ts";
import type { LightTickOwner, LightTickPlanRow } from "../../src/modules/lighttick/lighttick.types.ts";
import { createApplication } from "../support/create-test-application.ts";

const dsn = process.env.LIGHTTICK_TEST_DATABASE_URL;
if (!dsn || !["127.0.0.1", "localhost"].includes(new URL(dsn).hostname) || !new URL(dsn).pathname.startsWith("/grow_web_u1_"))
  throw Error("A disposable local LightTick test database is required.");

const owner: LightTickOwner = { appId: "lighttick", userId: "user_alice" };
const now = "2026-12-14T08:00:00.000Z";

/**
 * 足迹「提案转变行」的事件链断点回归（真实数据走查发现的 F2/F3）：
 * 1. 接受→撤销后（status='undone'），「确认调整提案」行必须保留——决定发生过，历史不可抹；
 * 2. G7 defer 撤销只落 proposal 级 proposal_undone 事件（无 plan 级 plan_proposal_undone），
 *    「撤销计划调整」行必须认账；两种撤销事件形态都各只出一行（防重复）。
 */
test("footprint proposal transition chain survives undo and reads both undone event shapes", async () => {
  await runPostgresMigrations({ connectionString: dsn, log: () => {} });
  const pool = new Pool({ connectionString: dsn });
  const repository = new PostgresLightTickRepository(pool);
  const seed = buildDefaultSeed(undefined, { includeLightTick: true });
  seed.appUsers.push({ ...owner, id: "footprint-events-user_alice", status: "ACTIVE", accountRegion: "UNKNOWN", joinedAt: now });
  const application = await createApplication({ seed, lighttickEnabled: true, lighttickRepository: repository });
  await pool.query("DELETE FROM zook_lighttick_change_proposals WHERE id LIKE 'prop-%'");
  await pool.query("DELETE FROM zook_lighttick_plan_cycles WHERE id LIKE 'base-%' OR id LIKE 'applied-%'");
  await pool.query("DELETE FROM zook_lighttick_execution_events WHERE id LIKE 'ev-%'");

  const planRow = (id: string, source: string, goalId: string, updatedAt: string): LightTickPlanRow =>
    ({ ...owner, id, goalId, granularity: "week", status: "active", source,
      periodStart: "2026-12-01", periodEnd: "2026-12-07", proposal: {}, version: 1,
      createdAt: updatedAt, updatedAt });

  const savePlan = (row: LightTickPlanRow) => repository.savePlan(row, {
    event: { ...owner, id: `ev-plan-${row.id}`, aggregateType: "plan", aggregateId: row.id,
      eventType: "plan_seeded", aggregateVersion: 1, payload: {}, occurredAt: row.updatedAt, createdAt: row.updatedAt },
    change: { ...owner, entityType: "plan", entityId: row.id, entityVersion: 1, operation: "upsert",
      snapshot: { status: row.status }, changedAt: row.updatedAt },
  });

  type ProposalSeed = {
    id: string; tag: string; createdAt: string; decidedAt: string;
    status: "accepted" | "undone";
    undoneEvent: "proposal-level" | "plan-level" | "none"; undoneAt?: string;
  };

  const seedProposal = async (seedRow: ProposalSeed) => {
    const goalId = `goal-${seedRow.tag}`;
    const base = await savePlan(planRow(`base-${seedRow.tag}`, "manual", goalId, seedRow.createdAt));
    const applied = await savePlan(planRow(`applied-${seedRow.tag}`, `proposal:${seedRow.id}`, goalId, seedRow.createdAt));
    await repository.saveProposal({
      ...owner, id: seedRow.id, planId: base.id, basePlanVersion: 1, status: seedRow.status, reason: "low_energy",
      diff: [{ kind: "defer_task" }], impact: { applied_plan_id: applied.id, ai_run_id: `lighttick_run_${seedRow.tag}` },
      expiresAt: "2027-01-01T00:00:00.000Z", decidedAt: seedRow.decidedAt, version: 1,
      createdAt: seedRow.createdAt, updatedAt: seedRow.decidedAt,
    });
    if (seedRow.undoneEvent === "proposal-level")
      await repository.saveExecutionEvents([{ ...owner, id: `ev-${seedRow.tag}`, aggregateType: "proposal",
        aggregateId: seedRow.id, eventType: "proposal_undone", aggregateVersion: 2,
        payload: { event: "undone", actor: "user" }, occurredAt: seedRow.undoneAt!, createdAt: seedRow.undoneAt! }]);
    if (seedRow.undoneEvent === "plan-level")
      await repository.saveExecutionEvents([{ ...owner, id: `ev-${seedRow.tag}`, aggregateType: "plan",
        aggregateId: `applied-${seedRow.tag}`, eventType: "plan_proposal_undone", aggregateVersion: 2,
        payload: { event: "undone", actor: "user" }, occurredAt: seedRow.undoneAt!, createdAt: seedRow.undoneAt! }]);
    return applied.id;
  };

  // A：G7 defer 撤销形态（proposal 级 proposal_undone）——F2＋F3 断链场景
  await seedProposal({ id: "prop-defer-undo", tag: "a", status: "undone",
    createdAt: "2026-12-10T02:00:00.000Z", decidedAt: "2026-12-10T03:00:00.000Z",
    undoneEvent: "proposal-level", undoneAt: "2026-12-10T04:00:00.000Z" });
  // B：接受未撤销的对照——确认行与撤销缺席都不得回归
  await seedProposal({ id: "prop-accepted", tag: "b", status: "accepted",
    createdAt: "2026-12-11T02:00:00.000Z", decidedAt: "2026-12-11T03:00:00.000Z", undoneEvent: "none" });
  // C：estimate-undo 形态（plan 级 plan_proposal_undone）——撤销行只出一行
  await seedProposal({ id: "prop-plan-undo", tag: "c", status: "undone",
    createdAt: "2026-12-12T02:00:00.000Z", decidedAt: "2026-12-12T03:00:00.000Z",
    undoneEvent: "plan-level", undoneAt: "2026-12-12T04:00:00.000Z" });

  const readTimeline = async (filter?: string) => {
    const items: LightTickTimelinePage["items"] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 10; page++) {
      const result = await application.app.handle({
        method: "GET", path: "/api/v1/lighttick/timeline",
        query: { limit: "20", ...(filter ? { filter } : {}), ...(cursor ? { cursor } : {}) },
        headers: {
          authorization: "Bearer " + application.services.tokenService.issueAccessToken(owner.userId, owner.appId),
          "x-app-id": owner.appId, "x-lighttick-task-schema": "2",
        },
      });
      assert.equal(result.statusCode, 200, JSON.stringify(result.body));
      const body = result.body.data as LightTickTimelinePage;
      items.push(...body.items);
      if (!body.next_cursor) break;
      cursor = body.next_cursor;
    }
    return items;
  };

  const titlesOf = (items: LightTickTimelinePage["items"], proposalId: string) =>
    items.filter(item => item.resource_id === proposalId).map(item => item.title);
  const eventsOf = (items: LightTickTimelinePage["items"], proposalId: string) =>
    items.filter(item => item.resource_id === proposalId).map(item => item.event);

  const all = await readTimeline();
  const mine = await readTimeline("mine");

  const a = titlesOf(all, "prop-defer-undo");
  assert.equal(a.length, 4, `A 接受→撤销后仍应有 生成/确认/应用/撤销 四行，实际 ${JSON.stringify(a)}`);
  assert.ok(a.includes("生成调整提案") && a.includes("应用计划调整"));
  assert.ok(a.includes("确认调整提案"), "F2：撤销不能抹掉已发生的确认决定");
  assert.equal(a.filter(title => title === "撤销计划调整").length, 1);
  assert.equal(a[0], "撤销计划调整", "撤销行时间最新应排首");

  const mineA = eventsOf(mine, "prop-defer-undo");
  assert.ok(mineA.includes("confirmed"), "F2：我的决定里必须能查到这次确认");
  assert.ok(mineA.includes("undone"), "F3：我的决定里必须能查到这次撤销");

  const b = titlesOf(all, "prop-accepted");
  assert.equal(b.length, 3, `B 未撤销应有 生成/确认/应用 三行，实际 ${JSON.stringify(b)}`);
  assert.ok(!b.includes("撤销计划调整"));
  assert.ok(titlesOf(mine, "prop-accepted").includes("确认调整提案"));

  const c = titlesOf(all, "prop-plan-undo");
  assert.equal(c.filter(title => title === "撤销计划调整").length, 1,
    `C 两种撤销事件形态并存也只出一行撤销行，实际 ${JSON.stringify(c)}`);
  assert.ok(c.includes("确认调整提案"), "C：plan 级撤销同样保留确认行");
  assert.equal(titlesOf(mine, "prop-plan-undo").filter(title => title === "撤销计划调整").length, 1);

  // L2 人话摘要数据源：提案转变行带 reason 作 snippet，前端据此生成「发生了什么」一句话
  const snippets = all.filter(item => item.kind === "proposal" && item.resource_id === "prop-defer-undo")
    .map(item => item.snippet);
  assert.ok(snippets.length > 0 && snippets.every(snippet => snippet === "low_energy"),
    `提案行 snippet 应为 reason，实际 ${JSON.stringify(snippets)}`);

  await pool.end();
});
