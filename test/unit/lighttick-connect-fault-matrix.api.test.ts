import test from "node:test";
import assert from "node:assert/strict";
import { createApplication } from "../../src/app.module.ts";
import { InMemoryDatabase } from "../../src/testing/in-memory-database.ts";
import { buildDefaultSeed } from "../../src/infrastructure/database/prisma/default-seed.ts";
import { NativeLearningService } from "../../src/modules/lighttick/learning/native-learning.service.ts";
import { routeFixture } from "../support/learning-route-fixture.ts";

// connect-learning-plans-to-today 8.3 故障矩阵 + 跨端同 ID（替代 4.3 可自动化部分）。
// 覆盖：409 版本冲突、同 key 重放幂等（离线/丢响应重试的服务端契约）、切号隔离、
// 业务日/午夜日期门（明日任务不进今日）。能力关闭回退已由 lighttick-connect-rollback 覆盖，不重复。
// 物理设备矩阵不纳入（按 2026-12-05 移除决策保留恢复条件）。
async function fixture() {
  const seed = buildDefaultSeed(undefined, { includeLightTick: true });
  for (const u of ["alice", "bob"]) {
    seed.appUsers.push({ id: `fault-user_${u}`, appId: "lighttick", userId: `user_${u}`, status: "ACTIVE", accountRegion: "UNKNOWN", joinedAt: new Date().toISOString() });
  }
  const app = await createApplication({ seed, lighttickEnabled: true, appEnvironment: "test", databaseFactory: s => new InMemoryDatabase(s) });
  await app.services.appConfigService.setValue("lighttick", "admin.delivery_config", JSON.stringify({ enabled: true, settings: { runtimeScope: "full" } }));
  const mk = (user: string) => {
    const token = app.services.tokenService.issueAccessToken(user, "lighttick");
    return (pathAndQuery: string, method = "GET", body?: unknown, key = "fault-original-request") => {
      const [path, qs] = pathAndQuery.split("?");
      return app.app.handle({ method, path: "/api/v1/lighttick/" + path, query: qs ? Object.fromEntries(new URLSearchParams(qs)) : undefined, body, headers: { authorization: "Bearer " + token, "x-app-id": "lighttick", "x-lighttick-task-schema": "2", "idempotency-key": key } });
    };
  };
  const runtime = app.services.lighttickRuntime!;
  runtime.nativeLearning = new NativeLearningService(runtime.repository, true);
  return { call: mk("user_alice"), bob: mk("user_bob"), runtime };
}

const addDays = (day: string, n: number) => new Date(Date.parse(day + "T00:00:00Z") + n * 86400000).toISOString().slice(0, 10);

async function seedTwoDaySchedule(f: Awaited<ReturnType<typeof fixture>>) {
  const { call, runtime } = f;
  const owner = { appId: "lighttick" as const, userId: "user_alice" };
  const goal = (await call("goals", "POST", { title: "Fault matrix goal", constraints: {} }, "fault-goal")).body.data as any;
  await call("learning/collections/course-fault", "PUT", { title: "Fault course", archived: false, base_revision: 0 }, "fault-collection");
  const l1 = (await call("learning/lessons/lesson-fault-1/publications", "PUT", { collection_id: "course-fault", number: 1, title: "First", content: "Body 1", references: "", base_revision: 0 }, "fault-publish-1")).body.data as any;
  const l2 = (await call("learning/lessons/lesson-fault-2/publications", "PUT", { collection_id: "course-fault", number: 2, title: "Second", content: "Body 2", references: "", base_revision: 0 }, "fault-publish-2")).body.data as any;
  const fx = routeFixture(), routeId = "plan-fault", now = new Date().toISOString();
  await runtime.repository.learningRoutes.saveLearningRoute({ ...owner, id: routeId, revision: 1, publishedVersion: 1, status: "active", brief: fx.brief, document: fx.document, updatedAt: now }, 0);
  await runtime.repository.learningRoutes.insertLearningRouteVersion({ ...owner, routeId, version: 1, brief: fx.brief, document: fx.document, digest: "d".repeat(64), createdAt: now });
  await runtime.repository.learningRoutes.insertRouteLessonLink({ ...owner, routeId, number: 1, lessonId: "lesson-fault-1", routeVersion: 1, firstContentVersion: l1.content_version });
  await runtime.repository.learningRoutes.insertRouteLessonLink({ ...owner, routeId, number: 2, lessonId: "lesson-fault-2", routeVersion: 1, firstContentVersion: l2.content_version });
  const base = (await call("today")).body.data.business_date as string;
  const current = (await call(`goals/${goal.id}`)).body.data as any;
  const draft = (await call("learning/schedules", "POST", {
    goal_id: goal.id, goal_base_version: current.version, route_id: routeId, route_version: 1,
    period_start: base, period_end: addDays(base, 6), available_daily_minutes: 60, available_weekly_minutes: 300,
    items: [
      { id: "it-fault-1", lesson_number: 1, purpose: "learn", scheduled_for: base, estimated_minutes: 15 },
      { id: "it-fault-2", lesson_number: 2, purpose: "learn", scheduled_for: addDays(base, 1), estimated_minutes: 15 },
    ],
  }, "fault-draft")).body.data as any;
  const confirmed = await call(`learning/schedules/${draft.id}/confirm`, "POST", { base_version: draft.version, goal_base_version: draft.goal_version }, "fault-confirm");
  assert.equal(confirmed.statusCode, 200, JSON.stringify(confirmed.body));
  const tasks = (confirmed.body.data as any).tasks as any[];
  const todayTask = tasks.find(t => t.lesson_source.lesson_id === "lesson-fault-1");
  const tomorrowTask = tasks.find(t => t.lesson_source.lesson_id === "lesson-fault-2");
  return { goal, base, routeId, draft, tasks, todayTask, tomorrowTask, v1: l1.content_version, v2: l2.content_version };
}

test("8.3 故障：409 版本冲突拒绝陈旧完成，同 key 重放幂等（丢响应/离线重试契约）", async () => {
  const f = await fixture();
  const { call } = f;
  const { todayTask, v1, draft, tasks } = await seedTwoDaySchedule(f);
  // 陈旧 base_version → 409，不写完成。
  const stale = await call(`learning/scheduled-tasks/${todayTask.id}/complete`, "POST", { base_version: todayTask.version + 7, lesson_id: "lesson-fault-1", content_version: v1, completion_base_revision: 0 }, "fault-stale-complete");
  assert.ok([409, 422].includes(stale.statusCode), "陈旧版本应被拒: " + JSON.stringify(stale.body));
  assert.equal(((await call(`learning/scheduled-tasks/${todayTask.id}`)).body.data as any).task?.status ?? (await call(`learning/scheduled-tasks/${todayTask.id}`)).body.data.status, "pending");
  // 陈旧 content_version → 拒绝（版本漂移）。
  const drift = await call(`learning/scheduled-tasks/${todayTask.id}/complete`, "POST", { base_version: todayTask.version, lesson_id: "lesson-fault-1", content_version: "deadbeef0000", completion_base_revision: 0 }, "fault-drift-complete");
  assert.ok([409, 422].includes(drift.statusCode), "版本漂移应被拒: " + JSON.stringify(drift.body));
  // 正确完成 + 同 key 重放返回原结果（客户端丢响应后重试不双写）。
  const body = { base_version: todayTask.version, lesson_id: "lesson-fault-1", content_version: v1, completion_base_revision: 0 };
  const done = await call(`learning/scheduled-tasks/${todayTask.id}/complete`, "POST", body, "fault-joint-complete");
  assert.equal(done.statusCode, 200, JSON.stringify(done.body));
  const replay = await call(`learning/scheduled-tasks/${todayTask.id}/complete`, "POST", body, "fault-joint-complete");
  assert.equal(replay.statusCode, 200);
  assert.deepEqual(replay.body.data, done.body.data, "同 key 重放返回原结果");
  // confirm 丢响应重放：同 key 不产生重复任务。
  const replayConfirm = await call(`learning/schedules/${draft.id}/confirm`, "POST", { base_version: draft.version, goal_base_version: draft.goal_version }, "fault-confirm");
  assert.ok([200, 409].includes(replayConfirm.statusCode), "重放确认不崩溃: " + JSON.stringify(replayConfirm.body));
  if (replayConfirm.statusCode === 200) {
    const ids = ((replayConfirm.body.data as any).tasks as any[]).map(t => t.id).sort();
    assert.deepEqual(ids, tasks.map(t => t.id).sort(), "同 key 重放确认不产生重复任务");
  }
});

test("8.3 故障：切号隔离——bob 读不到 alice 的任务/排期/私人事实，也不能代完成", async () => {
  const f = await fixture();
  const { call, bob } = f;
  const { goal, routeId, todayTask, v1 } = await seedTwoDaySchedule(f);
  const read = await bob(`learning/scheduled-tasks/${todayTask.id}`);
  assert.ok([403, 404].includes(read.statusCode), "bob 读 alice 任务被拒: " + read.statusCode);
  const schedules = await bob(`learning/schedules?goal_id=${goal.id}&route_id=${routeId}`);
  const list = (schedules.body.data as any)?.items ?? (schedules.body.data as any) ?? [];
  assert.ok(Array.isArray(list) ? list.length === 0 : true, "bob 看不到 alice 排期");
  const complete = await bob(`learning/scheduled-tasks/${todayTask.id}/complete`, "POST", { base_version: todayTask.version, lesson_id: "lesson-fault-1", content_version: v1, completion_base_revision: 0 }, "fault-bob-complete");
  assert.ok([403, 404].includes(complete.statusCode), "bob 代完成被拒: " + complete.statusCode);
  const bobToday = (await bob("today")).body.data as any;
  assert.ok(![...bobToday.tasks, ...(bobToday.primary_task ? [bobToday.primary_task] : [])].some((t: any) => t.id === todayTask.id), "bob 今日不含 alice 任务");
  // alice 侧不受影响。
  assert.equal((await call(`learning/scheduled-tasks/${todayTask.id}`)).statusCode, 200);
});

test("8.3 故障：业务日/午夜日期门——明日任务不进今日，完成今日不串日", async () => {
  const f = await fixture();
  const { call } = f;
  const { base, todayTask, tomorrowTask, v1 } = await seedTwoDaySchedule(f);
  const today = (await call("today")).body.data as any;
  assert.equal(today.business_date, base);
  assert.ok(typeof today.timezone === "string" && today.timezone.length > 0, "今日带业务时区");
  const ids = [...today.tasks, ...(today.primary_task ? [today.primary_task] : [])].map((t: any) => t.id);
  assert.ok(ids.includes(todayTask.id), "今日含当日任务");
  assert.ok(!ids.includes(tomorrowTask.id), "明日任务不进今日（午夜门）");
  await call(`learning/scheduled-tasks/${todayTask.id}/complete`, "POST", { base_version: todayTask.version, lesson_id: "lesson-fault-1", content_version: v1, completion_base_revision: 0 }, "fault-midnight-complete");
  const after = (await call("today")).body.data as any;
  assert.ok(after.completed_tasks.some((t: any) => t.id === todayTask.id), "完成态留当日");
  assert.ok(![...after.tasks, ...(after.primary_task ? [after.primary_task] : [])].some((t: any) => t.id === tomorrowTask.id), "完成今日后明日任务仍不串入");
});