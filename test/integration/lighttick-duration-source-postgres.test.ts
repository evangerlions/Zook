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

/**
 * G5a 计时来源：完成写入的来源标注在真实存储与 HTTP 读回上闭环。
 * 1. 新写入三分（timer/manual/estimate），读回带 actual_duration_source；
 * 2. 混合写入取来源强度最高者（计时 > 手填 > 预估），不降级；
 * 3. 上线前无标注的历史时长读作 unknown（不回写、不猜来源）。
 */
test("task completions carry duration source through storage and HTTP reads", async () => {
  await runPostgresMigrations({ connectionString: dsn, log: () => {} });
  const pool = new Pool({ connectionString: dsn });
  const repository = new PostgresLightTickRepository(pool);
  const seed = buildDefaultSeed(undefined, { includeLightTick: true });
  seed.appUsers.push({ ...owner, id: "duration-source-user", status: "ACTIVE", accountRegion: "UNKNOWN", joinedAt: now });
  const application = await createApplication({ seed, lighttickEnabled: true, lighttickRepository: repository });

  const goal = await new LightTickGoalService(repository, () => new Date(now)).create(owner, { title: "duration source", constraints: {} });
  const plans = new LightTickPlanService(repository, () => new Date(now));
  const draft = await plans.createProposed(owner, {
    goalId: goal.id, source: "template", granularity: "week", periodStart: "2026-12-14", periodEnd: "2026-12-20",
    tasks: [
      { title: "timed task", estimatedMinutes: 10, scheduledFor: "2026-12-14" },
      { title: "mixed task", estimatedMinutes: 10, scheduledFor: "2026-12-15" },
      { title: "legacy task", estimatedMinutes: 10, scheduledFor: "2026-12-16" },
    ],
  });
  const confirmed = await plans.confirm(owner, draft.id, draft.version);
  const [timed, mixed, legacy] = confirmed.tasks;
  await pool.query("UPDATE zook_lighttick_tasks SET actual_minutes=40, actual_duration_source=NULL WHERE id=$1", [legacy!.id]);

  let key = 0;
  const runTag = `ds-${Date.now().toString(36)}`;
  const post = async (path: string, body: Record<string, unknown>) => {
    const result = await application.app.handle({
      method: "POST", path, body, headers: {
        authorization: "Bearer " + application.services.tokenService.issueAccessToken(owner.userId, owner.appId),
        "x-app-id": owner.appId, "x-lighttick-task-schema": "2", "idempotency-key": `${runTag}-${key++}`,
      },
    });
    return result;
  };
  const readTask = async (id: string) => {
    const result = await application.app.handle({
      method: "GET", path: `/api/v1/lighttick/tasks/${id}`, headers: {
        authorization: "Bearer " + application.services.tokenService.issueAccessToken(owner.userId, owner.appId),
        "x-app-id": owner.appId, "x-lighttick-task-schema": "2",
      },
    });
    assert.equal(result.statusCode, 200, JSON.stringify(result.body));
    if (process.env.DS_DEBUG) console.log("READ", id, JSON.stringify(result.body.data));
    return result.body.data as { actual_duration_minutes?: number; actual_duration_source?: string };
  };

  // 1）计时完成：来源读回 timer
  const timedDone = await post(`/api/v1/lighttick/tasks/${timed!.id}/complete`, {
    base_version: timed!.version, actual_duration_minutes: 25, duration_source: "timer" });
  assert.equal(timedDone.statusCode, 200, JSON.stringify(timedDone.body));
  assert.equal((await readTask(timed!.id)).actual_duration_source, "timer");

  // 2）混合：先手填增量（manual），完成时计时增量（timer）→ 派生来源取强度最高者、不降级
  const mixedPartial = await post(`/api/v1/lighttick/tasks/${mixed!.id}/progress`, {
    base_version: mixed!.version, action: "record_partial", outcome: "做了一段", actual_minutes: 15, duration_source: "manual" });
  assert.equal(mixedPartial.statusCode, 200, JSON.stringify(mixedPartial.body));
  assert.equal((await readTask(mixed!.id)).actual_duration_source, "manual");
  const mixedAgain = await post(`/api/v1/lighttick/tasks/${mixed!.id}/complete`, {
    base_version: mixed!.version + 1, actual_duration_minutes: 10, actual_duration_incremental: true, duration_source: "timer" });
  assert.equal(mixedAgain.statusCode, 200, JSON.stringify(mixedAgain.body));
  assert.equal((await readTask(mixed!.id)).actual_duration_source, "timer", "计时 > 手填 > 预估，混合取强度最高者");

  // 3）历史无标注：读作 unknown；缺省来源的新写入按手填并接管未知
  assert.equal((await readTask(legacy!.id)).actual_duration_source, "unknown", "上线前的历史时长一律归来源未知");
  const legacyDone = await post(`/api/v1/lighttick/tasks/${legacy!.id}/complete`, {
    base_version: legacy!.version, actual_duration_minutes: 30 });
  assert.equal(legacyDone.statusCode, 200, JSON.stringify(legacyDone.body));
  assert.equal((await readTask(legacy!.id)).actual_duration_source, "manual", "缺省来源的新写入按手填归类");

  // 写入侧拒绝 unknown
  const rejected = await post(`/api/v1/lighttick/tasks/${timed!.id}/complete`, {
    base_version: timed!.version + 1, actual_duration_minutes: 5, duration_source: "unknown" });
  assert.equal(rejected.statusCode, 400, JSON.stringify(rejected.body));

  await pool.end();
});
