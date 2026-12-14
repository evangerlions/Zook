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

  const readTimeline = async (filter?: string, aggregate?: string, limit = 20) => {
    const items: LightTickTimelinePage["items"] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 10; page++) {
      const result = await application.app.handle({
        method: "GET", path: "/api/v1/lighttick/timeline",
        query: { limit: String(limit), ...(filter ? { filter } : {}), ...(aggregate ? { aggregate } : {}), ...(cursor ? { cursor } : {}) },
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

  // L2.2 对象聚合：提案生命周期折叠为一张卡，steps 全量留痕，按提案分页不重不漏
  const cardsOf = (items: LightTickTimelinePage["items"]) =>
    items.filter(item => item.proposal).map(item => item.proposal!);

  const aggregated = await readTimeline(undefined, "proposals");
  assert.deepEqual(cardsOf(aggregated).map(c => c.proposal_id).sort(),
    ["prop-accepted", "prop-defer-undo", "prop-plan-undo"], "聚合后每个提案恰好一张卡");
  const rowA = aggregated.find(item => item.resource_id === "prop-defer-undo")!;
  assert.equal(rowA.id, "prop-defer-undo:4", "卡片锚定最新转变，留痕编号与逐行模式一致");
  assert.equal(rowA.event, "undone");
  const cardA = rowA.proposal!;
  assert.equal(cardA.state, "undone");
  assert.deepEqual(cardA.steps.map(s => s.event), ["generated", "confirmed", "applied", "undone"]);
  assert.deepEqual(cardA.steps.map(s => s.event_id),
    ["prop-defer-undo:1", "prop-defer-undo:2", "prop-defer-undo:3", "prop-defer-undo:4"], "步骤留痕编号与逐行模式同形");
  assert.equal(cardA.steps.at(-1)?.actor, "user");
  assert.equal(cardA.applied_plan_id, "applied-a", "卡片带计划/目标入口所需 id");
  assert.equal(cardA.plan_id, "base-a");
  assert.equal(cardsOf(aggregated).find(c => c.proposal_id === "prop-accepted")!.steps.length, 3,
    "未撤销提案没有撤销步");

  const mineRows = await readTimeline("mine", "proposals");
  const mineBRow = mineRows.find(item => item.resource_id === "prop-accepted")!;
  assert.equal(mineBRow.id, "prop-accepted:2", "我的决定筛选锚定最新匹配转变（确认），不落在系统应用行");
  assert.equal(mineBRow.proposal?.state, "applied", "state 反映真实生命周期，不受筛选影响");
  assert.equal(mineBRow.proposal?.steps.length, 3, "步骤保留全量生命周期不受筛选裁剪");

  const aiRows = await readTimeline("ai", "proposals");
  assert.equal(aiRows.find(item => item.resource_id === "prop-defer-undo")!.id, "prop-defer-undo:1",
    "AI 筛选锚定生成行");

  // ai 筛选下事件快照行（actor 为空）全部排除，流内只剩三张卡——正好验证 limit=1 按提案分页
  const paged = await readTimeline("ai", "proposals", 1);
  assert.deepEqual(cardsOf(paged).map(c => c.proposal_id).sort(),
    ["prop-accepted", "prop-defer-undo", "prop-plan-undo"], "limit=1 按提案分页：三张卡不重复、不丢失");
  assert.equal(new Set(paged.map(item => item.id)).size, paged.length);

  await pool.end();
});

/**
 * L2.2b 跨期约定/每日上限内容补齐：
 * 1. 事件行按关联版本补内容——同一约定 v1/v2 各显示当时的 statement，不取最新版（按版本区分）；
 * 2. 每日上限行给出人话内容（值＋适用窗＋原因）；
 * 3. 来源撤权不泄露历史正文：内容只来自目标约束历史里的本人确认正文，
 *    来源反思正文（marker）不出现在足迹；来源已不可用时已确认历史仍可回看。
 */
test("footprint agreement and condition rows carry versioned content without leaking source bodies", async () => {
  await runPostgresMigrations({ connectionString: dsn, log: () => {} });
  const pool = new Pool({ connectionString: dsn });
  const repository = new PostgresLightTickRepository(pool);
  const seed = buildDefaultSeed(undefined, { includeLightTick: true });
  seed.appUsers.push({ ...owner, id: "footprint-events-user_alice", status: "ACTIVE", accountRegion: "UNKNOWN", joinedAt: now });
  const application = await createApplication({ seed, lighttickEnabled: true, lighttickRepository: repository });
  await pool.query("DELETE FROM zook_lighttick_execution_events WHERE id LIKE 'ev-l22b-%'");
  await pool.query("DELETE FROM zook_lighttick_reflections WHERE id LIKE 'refl-l22b%'");
  await pool.query("DELETE FROM zook_lighttick_goals WHERE id LIKE 'goal-l22b%'");

  // 来源反思正文带 marker：足迹读模型不得引用它
  await repository.saveReflection({
    ...owner, id: "refl-l22b", goalId: "goal-l22b", periodStart: "2026-12-01", periodEnd: "2026-12-07",
    content: "SRC-LEAK-MARKER-9f3 本周反思原文", nextAction: "继续", version: 1, createdAt: now, updatedAt: now,
  });

  const statementV1 = "每周至少三次训练";
  const statementV2 = "每周至少两次训练";
  await repository.saveGoal({
    ...owner, id: "goal-l22b", title: "体能目标", status: "active", version: 1,
    constraints: {
      review_agreements: [
        { id: "agr-l22b", version: 1, source: { kind: "reflection", id: "refl-l22b", version: 1 },
          scope: "ongoing", starts_on: "2026-12-15", ends_on: null, statement: statementV1, active: true, confirmed_at: "2026-12-14T02:00:00.000Z" },
        { id: "agr-l22b", version: 2, source: { kind: "reflection", id: "refl-l22b", version: 1 },
          scope: "ongoing", starts_on: "2026-12-15", ends_on: null, statement: statementV2, active: true, confirmed_at: "2026-12-14T03:00:00.000Z" },
        { id: "agr-l22b", version: 3, source: { kind: "reflection", id: "refl-l22b", version: 1 },
          scope: "ongoing", starts_on: "2026-12-15", ends_on: null, statement: statementV2, active: false, confirmed_at: "2026-12-14T04:00:00.000Z" },
      ],
      confirmed_planning_conditions: {
        schema_version: 1,
        revisions: [
          { id: "cond-l22b", revision: 1, sequence: 1, scope: "temporary", starts_on: "2026-12-15", ends_on: "2026-12-21",
            daily_minutes: 120, active: true, reason: "考试周", confirmed_at: "2026-12-14T05:00:00.000Z" },
        ],
      },
    },
    createdAt: now, updatedAt: now,
  }, {
    event: { ...owner, id: "ev-l22b-goal", aggregateType: "goal", aggregateId: "goal-l22b",
      eventType: "goal_seeded", aggregateVersion: 1, payload: {}, occurredAt: now, createdAt: now },
    change: { ...owner, entityType: "goal", entityId: "goal-l22b", entityVersion: 1, operation: "upsert",
      snapshot: { id: "goal-l22b" }, changedAt: now },
  });
  await repository.saveExecutionEvents([
    { ...owner, id: "ev-l22b-1", aggregateType: "goal", aggregateId: "goal-l22b",
      eventType: "review_agreement_confirmed", aggregateVersion: 2,
      payload: { agreement_id: "agr-l22b", agreement_version: 1 }, occurredAt: "2026-12-14T02:00:00.000Z", createdAt: "2026-12-14T02:00:00.000Z" },
    { ...owner, id: "ev-l22b-2", aggregateType: "goal", aggregateId: "goal-l22b",
      eventType: "review_agreement_confirmed", aggregateVersion: 3,
      payload: { agreement_id: "agr-l22b", agreement_version: 2 }, occurredAt: "2026-12-14T03:00:00.000Z", createdAt: "2026-12-14T03:00:00.000Z" },
    { ...owner, id: "ev-l22b-3", aggregateType: "goal", aggregateId: "goal-l22b",
      eventType: "review_agreement_withdrawn", aggregateVersion: 4,
      payload: { agreement_id: "agr-l22b", agreement_version: 3 }, occurredAt: "2026-12-14T04:00:00.000Z", createdAt: "2026-12-14T04:00:00.000Z" },
    { ...owner, id: "ev-l22b-4", aggregateType: "goal", aggregateId: "goal-l22b",
      eventType: "goal_condition_confirmed", aggregateVersion: 5,
      payload: { condition_id: "cond-l22b", condition_version: 1, scope: "temporary" }, occurredAt: "2026-12-14T05:00:00.000Z", createdAt: "2026-12-14T05:00:00.000Z" },
    { ...owner, id: "ev-l22b-5", aggregateType: "goal", aggregateId: "goal-l22b",
      eventType: "goal_condition_invalidated", aggregateVersion: 6,
      payload: { condition_id: "cond-l22b", condition_version: 1, scope: "temporary" }, occurredAt: "2026-12-14T06:00:00.000Z", createdAt: "2026-12-14T06:00:00.000Z" },
  ]);

  const items: LightTickTimelinePage["items"] = [];
  let cursor: string | undefined;
  for (let page = 0; page < 10; page++) {
    const result = await application.app.handle({
      method: "GET", path: "/api/v1/lighttick/timeline",
      query: { limit: "50", ...(cursor ? { cursor } : {}) },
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
  const rows = items.filter(item => item.goal_id === "goal-l22b");
  const byTitle = (title: string) => rows.filter(item => item.title === title);

  const confirms = byTitle("确认跨期约定");
  assert.equal(confirms.length, 2, `约定确认应有 v1/v2 两行，实际 ${JSON.stringify(rows.map(i => i.title))}`);
  const v1 = confirms.find(item => item.event === "confirmed")!;
  const v2 = confirms.find(item => item.event === "modified")!;
  assert.equal(v1.snippet, statementV1, "按关联版本补内容：v1 行显示 v1 的 statement（不取最新版）");
  assert.equal(v2.snippet, statementV2, "v2 更新行显示 v2 的 statement");
  assert.equal(byTitle("撤回跨期约定")[0].snippet, statementV2, "撤回行显示撤回那版的 statement");

  const condition = byTitle("确认每日时间上限")[0];
  assert.equal(condition.snippet, "每天 120 分钟（2026-12-15 至 2026-12-21）；考试周",
    "每日上限行给出值＋适用窗＋原因的人话内容");
  assert.equal(byTitle("撤回每日时间上限")[0].snippet, condition.snippet, "撤回行显示被撤回那版的内容");

  // 来源撤权不泄露历史正文：来源反思正文不得出现在足迹任何字段
  assert.ok(!JSON.stringify(items).includes("SRC-LEAK-MARKER"),
    "足迹只带本人确认正文，来源反思正文不得泄露");
  assert.ok(rows.every(item => (item.snippet ?? "").length > 0), "来源不可用不影响已确认历史回看");

  await pool.end();
});
