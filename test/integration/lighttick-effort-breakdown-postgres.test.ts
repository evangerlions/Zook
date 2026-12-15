import assert from "node:assert/strict";
import test from "node:test";
import { Pool } from "pg";
import { runPostgresMigrations } from "../../src/infrastructure/database/postgres/migrate.ts";
import { PostgresLightTickRepository } from "../../src/infrastructure/database/postgres/postgres-lighttick-repository.ts";
import { buildDefaultSeed } from "../../src/infrastructure/database/prisma/default-seed.ts";
import { LightTickGoalService } from "../../src/modules/lighttick/lighttick-goal.service.ts";
import { LightTickPlanService } from "../../src/modules/lighttick/lighttick-plan.service.ts";
import type { LightTickOwner } from "../../src/modules/lighttick/lighttick.types.ts";
import { createApplication } from "../support/create-test-application.ts";

const dsn = process.env.LIGHTTICK_TEST_DATABASE_URL;
if (!dsn || !["127.0.0.1", "localhost"].includes(new URL(dsn).hostname) || !new URL(dsn).pathname.startsWith("/grow_web_u1_"))
  throw Error("A disposable local LightTick test database is required.");

const owner: LightTickOwner = { appId: "lighttick", userId: "user_alice" };
const now = "2026-12-14T09:00:00.000Z";

type TaskRead = {
  actual_duration_minutes?: number;
  actual_minutes_by_source?: Record<string, number>;
};
type OverviewRead = {
  totals: { effort: Record<string, number> };
};

/**
 * G5b 投入分账：分账在真实存储上闭环。
 * 1. 混合写入（手填＋计时）逐笔落桶，读回可还原；
 * 2. 旧账（分账列为 NULL）读作整笔来源未知；
 * 3. 完成撤销后分账随前值整体恢复（不按负 delta 轧账）；
 * 4. 成长概览三栏（实际/预估/缺失）与逐笔分账可对账。
 */
test("effort breakdown survives storage, undo and aggregation", async () => {
  await runPostgresMigrations({ connectionString: dsn, log: () => {} });
  const pool = new Pool({ connectionString: dsn });
  const repository = new PostgresLightTickRepository(pool);
  const seed = buildDefaultSeed(undefined, { includeLightTick: true });
  seed.appUsers.push({ ...owner, id: "effort-breakdown-user", status: "ACTIVE", accountRegion: "UNKNOWN", joinedAt: now });
  const application = await createApplication({ seed, lighttickEnabled: true, lighttickRepository: repository });
  // 共享测试库会累积历史用例行：清掉 user_alice 的 LightTick 任务，保证成长口径可断言。
  await pool.query("DELETE FROM zook_lighttick_task_steps WHERE task_id IN (SELECT id FROM zook_lighttick_tasks WHERE app_id=$1 AND user_id=$2)", [owner.appId, owner.userId]);
  await pool.query("DELETE FROM zook_lighttick_tasks WHERE app_id=$1 AND user_id=$2", [owner.appId, owner.userId]);

  const goal = await new LightTickGoalService(repository, () => new Date(now)).create(owner, { title: "effort breakdown", constraints: {} });
  const plans = new LightTickPlanService(repository, () => new Date(now));
  const draft = await plans.createProposed(owner, {
    goalId: goal.id, source: "template", granularity: "week", periodStart: "2026-12-14", periodEnd: "2026-12-20",
    tasks: [
      { title: "mixed task", estimatedMinutes: 60, scheduledFor: "2026-12-14" },
      { title: "legacy task", estimatedMinutes: 10, scheduledFor: "2026-12-15" },
      { title: "unrecorded task", estimatedMinutes: 25, scheduledFor: "2026-12-14" },
      { title: "undo task", estimatedMinutes: 45, scheduledFor: "2026-12-16" },
    ],
  });
  const confirmed = await plans.confirm(owner, draft.id, draft.version);
  const [mixed, legacy, unrecorded, undoTask] = confirmed.tasks;
  // 旧账：有实际分钟但无分账记录（上线前的历史数据形态），补成已完成以便进成长口径
  await pool.query(
    "UPDATE zook_lighttick_tasks SET actual_minutes=40, actual_duration_source=NULL, actual_minutes_by_source=NULL, status='completed', completed_at=$2 WHERE id=$1",
    [legacy!.id, now]);

  let key = 0;
  const runTag = `eb-${Date.now().toString(36)}`;
  const post = async (path: string, body: Record<string, unknown>) => application.app.handle({
    method: "POST", path, body, headers: {
      authorization: "Bearer " + application.services.tokenService.issueAccessToken(owner.userId, owner.appId),
      "x-app-id": owner.appId, "x-lighttick-task-schema": "2", "idempotency-key": `${runTag}-${key++}`,
    },
  });
  const expectOk = (result: { statusCode: number; body: unknown }) =>
    assert.equal(result.statusCode, 200, JSON.stringify(result.body));
  const readTask = async (id: string) => {
    const result = await application.app.handle({
      method: "GET", path: `/api/v1/lighttick/tasks/${id}`, headers: {
        authorization: "Bearer " + application.services.tokenService.issueAccessToken(owner.userId, owner.appId),
        "x-app-id": owner.appId, "x-lighttick-task-schema": "2",
      },
    });
    assert.equal(result.statusCode, 200, JSON.stringify(result.body));
    return result.body.data as TaskRead;
  };
  const readOverview = async () => {
    const result = await application.app.handle({
      method: "GET", path: "/api/v1/lighttick/growth/overview", headers: {
        authorization: "Bearer " + application.services.tokenService.issueAccessToken(owner.userId, owner.appId),
        "x-app-id": owner.appId, "x-lighttick-task-schema": "2",
      },
    });
    assert.equal(result.statusCode, 200, JSON.stringify(result.body));
    return result.body.data as OverviewRead;
  };

  // 1）手填 15＋计时 10 的混合写入逐笔落桶，读回可还原
  expectOk(await post(`/api/v1/lighttick/tasks/${mixed!.id}/progress`, {
    base_version: mixed!.version, action: "record_partial", outcome: "做了一段", actual_minutes: 15, duration_source: "manual" }));
  expectOk(await post(`/api/v1/lighttick/tasks/${mixed!.id}/complete`, {
    base_version: mixed!.version + 1, actual_duration_minutes: 10, actual_duration_incremental: true, duration_source: "timer" }));
  assert.deepEqual((await readTask(mixed!.id)).actual_minutes_by_source, { manual: 15, timer: 10 }, "手填 15＋计时 10 可分账还原");

  // 2）旧账读作整笔来源未知（不回写、不猜来源）
  assert.deepEqual((await readTask(legacy!.id)).actual_minutes_by_source, { unknown: 40 }, "旧账整笔归来源未知");

  // 3）完成撤销后分账随前值整体恢复（不是负 delta 轧账）
  expectOk(await post(`/api/v1/lighttick/tasks/${undoTask!.id}/progress`, {
    base_version: undoTask!.version, action: "record_partial", outcome: "先做一段", actual_minutes: 5, duration_source: "manual" }));
  expectOk(await post(`/api/v1/lighttick/tasks/${undoTask!.id}/complete`, {
    base_version: undoTask!.version + 1, actual_duration_minutes: 10, actual_duration_incremental: true, duration_source: "timer" }));
  expectOk(await post(`/api/v1/lighttick/tasks/${undoTask!.id}/undo-complete`, { base_version: undoTask!.version + 2 }));
  assert.deepEqual((await readTask(undoTask!.id)).actual_minutes_by_source, { manual: 5 }, "撤销恢复到完成前的分账前值");

  // 4）缺失记录任务：完成但无任何记账
  expectOk(await post(`/api/v1/lighttick/tasks/${unrecorded!.id}/complete`, { base_version: unrecorded!.version }));

  // 5）成长概览三栏与逐笔分账可对账（同批任务）
  const overview = await readOverview();
  const effort = overview.totals.effort;
  assert.equal(effort.timer_minutes, 10);
  assert.equal(effort.manual_minutes, 15);
  assert.equal(effort.unknown_minutes, 40, "旧账整笔归来源未知并入总量");
  assert.equal(effort.carried_estimate_minutes, 0);
  assert.equal(effort.recorded_minutes, 65, "实际记录＝计时＋手填＋来源未知");
  assert.equal(effort.estimated_minutes, 95, "预估独立展示（60＋10＋25，撤销未完成的任务不计）");
  assert.equal(effort.unrecorded_tasks, 1, "缺失记录单列（不拿预估顶实际）");

  // 6）周复盘同口径：实际记录/预估/缺失三栏一致，缺失不漏（actual 为 null 也要计）
  const weeklyResult = await application.app.handle({
    method: "GET", path: "/api/v1/lighttick/rhythm/weekly", query: { week_start: "2026-12-14" }, headers: {
      authorization: "Bearer " + application.services.tokenService.issueAccessToken(owner.userId, owner.appId),
      "x-app-id": owner.appId, "x-lighttick-task-schema": "2",
    },
  });
  assert.equal(weeklyResult.statusCode, 200, JSON.stringify(weeklyResult.body));
  const weeklyEffort = (weeklyResult.body.data as { stats: { effort: Record<string, number> } }).stats.effort;
  assert.equal(weeklyEffort.recorded_minutes, 65, "周复盘实际记录与逐笔分账可对账（25＋40）");
  assert.equal(weeklyEffort.timer_minutes, 10);
  assert.equal(weeklyEffort.manual_minutes, 15);
  assert.equal(weeklyEffort.unknown_minutes, 40);
  assert.equal(weeklyEffort.estimated_minutes, 95, "周复盘预估独立展示");
  assert.equal(weeklyEffort.unrecorded_tasks, 1, "缺失记录单列（actual_minutes 为 null 也计缺失）");
  pool.end();
});
