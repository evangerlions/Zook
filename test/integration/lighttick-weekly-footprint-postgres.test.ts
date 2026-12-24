import assert from "node:assert/strict";
import test from "node:test";
import { Pool } from "pg";
import { runPostgresMigrations } from "../../src/infrastructure/database/postgres/migrate.ts";
import { PostgresLightTickRepository } from "../../src/infrastructure/database/postgres/postgres-lighttick-repository.ts";
import { LightTickRhythmWeeklyService } from "../../src/modules/lighttick/lighttick-rhythm-weekly.service.ts";
import type { LightTickOwner, LightTickPlanRow } from "../../src/modules/lighttick/lighttick.types.ts";

const dsn = process.env.LIGHTTICK_TEST_DATABASE_URL;
if (!dsn || !["127.0.0.1", "localhost"].includes(new URL(dsn).hostname) || !new URL(dsn).pathname.startsWith("/grow_web_u1_"))
  throw Error("A disposable local LightTick test database is required.");

const owner: LightTickOwner = { appId: "lighttick", userId: "weekly-footprint-alice" };
const clock = () => new Date("2026-12-17T09:00:00.000Z");

/**
 * L3 周复盘足迹计数（真库）：
 * 1. 三项口径与足迹提案转变同源：AI 新提案＝generated 且 actor=ai；接受＝confirmed；撤销＝undone；
 * 2. 上周 AI 生成、本周接受并撤销 → 本周 0/1/1，applied 是接受的派生不重复计，拒绝不计；
 * 3. 非 AI 提案、learning_schedule 来源计划提案、周窗口外的提案都不计；
 * 4. 周窗口为 [周一 00:00Z, 下周一 00:00Z)，边界含起点不含终点。
 */
test("weekly footprint summary counts proposal transitions inside the review week", async () => {
  await runPostgresMigrations({ connectionString: dsn, log: () => {} });
  const pool = new Pool({ connectionString: dsn });
  const repository = new PostgresLightTickRepository(pool);

  await pool.query("DELETE FROM zook_lighttick_execution_events WHERE aggregate_id LIKE 'wf-%' OR id LIKE 'ev-wf-%'");
  await pool.query("DELETE FROM zook_lighttick_change_proposals WHERE id LIKE 'wf-%'");
  await pool.query("DELETE FROM zook_lighttick_plan_cycles WHERE id LIKE 'wf-%'");
  await pool.query("DELETE FROM zook_lighttick_goals WHERE id LIKE 'wf-%'");

  await pool.query(
    `INSERT INTO zook_lighttick_goals (id,app_id,user_id,title,status,version,created_at,updated_at)
     VALUES ($1,$2,$3,$4,'active',1,$5,$5)`,
    ["wf-g1", owner.appId, owner.userId, "L3 周复盘足迹", "2026-12-01T00:00:00.000Z"]);

  const planRow = (id: string, source: string, createdAt: string): LightTickPlanRow =>
    ({ ...owner, id, goalId: "wf-g1", granularity: "week", status: "active", source,
      periodStart: "2026-12-07", periodEnd: "2026-12-13", proposal: {}, version: 1,
      createdAt, updatedAt: createdAt });
  const savePlan = (row: LightTickPlanRow) => repository.savePlan(row, {
    event: { ...owner, id: `ev-${row.id}`, aggregateType: "plan", aggregateId: row.id,
      eventType: "plan_seeded", aggregateVersion: 1, payload: {}, occurredAt: row.updatedAt, createdAt: row.updatedAt },
    change: { ...owner, entityType: "plan", entityId: row.id, entityVersion: 1, operation: "upsert",
      snapshot: { status: row.status }, changedAt: row.updatedAt },
  });
  await savePlan(planRow("wf-base", "manual", "2026-12-01T00:00:00.000Z"));
  await savePlan(planRow("wf-learning", "learning_schedule", "2026-12-01T00:00:00.000Z"));
  await savePlan(planRow("wf-applied-a", "proposal:wf-prop-a", "2026-12-15T03:00:00.000Z"));

  const proposal = async (id: string, planId: string, fields: {
    status: string; createdAt: string; decidedAt?: string; ai?: boolean; appliedPlanId?: string;
  }) => {
    await repository.saveProposal({
      ...owner, id, planId, basePlanVersion: 1, status: fields.status,
      reason: `提案 ${id}`, diff: [{ kind: "adjust" }],
      impact: {
        ...(fields.ai === false ? {} : { ai_run_id: `run_${id}` }),
        ...(fields.appliedPlanId ? { applied_plan_id: fields.appliedPlanId } : {}),
      },
      expiresAt: "2027-01-01T00:00:00.000Z", ...(fields.decidedAt ? { decidedAt: fields.decidedAt } : {}),
      version: 1, createdAt: fields.createdAt, updatedAt: fields.decidedAt ?? fields.createdAt,
    });
  };
  const undoEvent = (id: string, aggregateType: "plan" | "proposal", aggregateId: string, occurredAt: string) =>
    repository.saveExecutionEvents([{ ...owner, id, aggregateType, aggregateId,
      eventType: aggregateType === "plan" ? "plan_proposal_undone" : "proposal_undone",
      aggregateVersion: 2, payload: { event: "undone", actor: "user" }, occurredAt, createdAt: occurredAt }]);

  // A：上周（12-08）AI 生成 → 本周 12-15 接受并应用，12-16 撤销 ⇒ 本周 0/1/1
  await proposal("wf-prop-a", "wf-base", { status: "undone", createdAt: "2026-12-08T02:00:00.000Z",
    decidedAt: "2026-12-15T03:00:00.000Z", appliedPlanId: "wf-applied-a" });
  await undoEvent("ev-wf-undo-a", "plan", "wf-applied-a", "2026-12-16T05:00:00.000Z");
  // B：本周（12-14 10:00）AI 生成，仍待定 ⇒ AI 新提案 +1
  await proposal("wf-prop-b", "wf-base", { status: "pending", createdAt: "2026-12-14T10:00:00.000Z" });
  // C：本周非 AI（无 ai_run_id）生成并接受 ⇒ 不计 AI 新提案，接受 +1
  await proposal("wf-prop-c", "wf-base", { status: "accepted", createdAt: "2026-12-15T01:00:00.000Z",
    decidedAt: "2026-12-15T02:00:00.000Z", ai: false });
  // D：本周 AI 生成并接受（未撤销）⇒ AI 新提案 +1、接受 +1
  await proposal("wf-prop-d", "wf-base", { status: "accepted", createdAt: "2026-12-16T01:00:00.000Z",
    decidedAt: "2026-12-16T02:00:00.000Z" });
  // E：本周 AI 生成、已拒绝（rejected 无 confirmed 转变）⇒ AI 新提案 +1，接受不计
  await proposal("wf-prop-e", "wf-base", { status: "rejected", createdAt: "2026-12-17T01:00:00.000Z" });
  // F：learning_schedule 来源计划的提案 ⇒ 与足迹一致被排除
  await proposal("wf-prop-f", "wf-learning", { status: "pending", createdAt: "2026-12-15T08:00:00.000Z" });
  // G：窗口边界：恰好周一 00:00Z 计入；恰好下周一 00:00Z 不计入
  await proposal("wf-prop-g", "wf-base", { status: "pending", createdAt: "2026-12-14T00:00:00.000Z" });
  await proposal("wf-prop-h", "wf-base", { status: "pending", createdAt: "2026-12-21T00:00:00.000Z" });

  const service = new LightTickRhythmWeeklyService(repository, clock);
  const week = await service.get(owner, "2026-12-14");
  assert.deepEqual(week.footprint_summary, { ai_generated: 4, accepted: 3, undone: 1 },
    "本周：AI 新提案 B/D/E/G=4，接受 A/C/D=3，撤销 A=1（A 上周生成不计入本周新提案；applied 不重复计；拒绝、非 AI、learning_schedule、下周边界都不计）");

  const lastWeek = await service.get(owner, "2026-12-07");
  assert.deepEqual(lastWeek.footprint_summary, { ai_generated: 1, accepted: 0, undone: 0 },
    "上周：只有 A 的生成事件落在上周，本周的接受/撤销不回流到上周");

  // 与足迹同口径对账：同周窗口 event=generated+filter=ai 的行数等于 AI 新提案数
  const generatedPage = await repository.listTimeline(owner, 100, undefined, "ai", "proposals",
    { kind: "proposal", event: "generated", from: "2026-12-14", to: "2026-12-20" });
  assert.equal(generatedPage.length, week.footprint_summary.ai_generated,
    "足迹 AI 新提案下钻结果与周复盘数字一致");

  await pool.end();
});

test("weekly footprint window follows the profile timezone like the local-day footprint drilldown", async () => {
  const { weeklyFootprintWindow } = await import("../../src/modules/lighttick/lighttick-rhythm-weekly.service.ts");
  assert.deepEqual(weeklyFootprintWindow("2026-12-14", "UTC"), {
    fromIso: "2026-12-14T00:00:00.000Z", toIso: "2026-12-21T00:00:00.000Z",
  });
  assert.deepEqual(weeklyFootprintWindow("2026-12-14", "Asia/Shanghai"), {
    fromIso: "2026-12-13T16:00:00.000Z", toIso: "2026-12-20T16:00:00.000Z",
  }, "东八区周一 00:00＝周日 16:00Z，与足迹本地日界 from/to 对齐");
  assert.deepEqual(weeklyFootprintWindow("2026-12-14", "Not/AZone"), {
    fromIso: "2026-12-14T00:00:00.000Z", toIso: "2026-12-21T00:00:00.000Z",
  }, "非法时区回退 UTC，不抛错");
});
