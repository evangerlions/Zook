import test from "node:test";
import assert from "node:assert/strict";
import { createApplication } from "../../src/app.module.ts";
import { InMemoryDatabase } from "../../src/testing/in-memory-database.ts";
import { buildDefaultSeed } from "../../src/infrastructure/database/prisma/default-seed.ts";
import { NativeLearningService } from "../../src/modules/lighttick/learning/native-learning.service.ts";
import { routeFixture } from "../support/learning-route-fixture.ts";

// connect-learning-plans-to-today 7.1 回退实测：full 下产生「课程排期→今日任务」真实数据后
// 收紧 runtimeScope=core，验证新入口（AI 生成/课程创作/新命令）503 诚实拒绝，
// 而已确认任务、来源锚定、私人学习事实、历史读取、普通任务执行与手动链（手动计划/手动排期/联合完成）不受影响；
// 恢复 full 后门重新打开且数据完好。口径以 README_API「core 保留手动链」为准（AC13/AC18）。
async function fixture(scope?: string) {
  const seed = buildDefaultSeed(undefined, { includeLightTick: true });
  seed.appUsers.push({ id: "rollback-user_alice", appId: "lighttick", userId: "user_alice", status: "ACTIVE", accountRegion: "UNKNOWN", joinedAt: new Date().toISOString() });
  const app = await createApplication({ seed, lighttickEnabled: true, appEnvironment: "test", databaseFactory: s => new InMemoryDatabase(s) });
  const setScope = async (value?: string) => app.services.appConfigService.setValue("lighttick", "admin.delivery_config", JSON.stringify({ enabled: true, settings: value === undefined ? {} : { runtimeScope: value } }));
  await setScope(scope);
  const token = app.services.tokenService.issueAccessToken("user_alice", "lighttick");
  const call = (pathAndQuery: string, method = "GET", body?: unknown, key = "rollback-original-request") => {
    const [path, qs] = pathAndQuery.split("?");
    return app.app.handle({ method, path: "/api/v1/lighttick/" + path, query: qs ? Object.fromEntries(new URLSearchParams(qs)) : undefined, body, headers: { authorization: "Bearer " + token, "x-app-id": "lighttick", "x-lighttick-task-schema": "2", "idempotency-key": key } });
  };
  const runtime = app.services.lighttickRuntime!;
  runtime.nativeLearning = new NativeLearningService(runtime.repository, true);
  return { call, setScope, runtime };
}

const addDays = (day: string, n: number) => new Date(Date.parse(day + "T00:00:00Z") + n * 86400000).toISOString().slice(0, 10);

/** full 下走真实 API 建目标、发布课程、挂接路线并确认排期，返回今日任务。 */
async function seedScheduledLesson(f: Awaited<ReturnType<typeof fixture>>) {
  const { call, runtime } = f;
  const owner = { appId: "lighttick" as const, userId: "user_alice" };
  const goal = (await call("goals", "POST", { title: "Connect rollback course goal", constraints: {} }, "rollback-goal-create")).body.data as any;
  assert.ok(goal?.id, "goal created");
  assert.equal((await call("learning/collections/course-rollback", "PUT", { title: "Rollback course", archived: false, base_revision: 0 }, "rollback-collection")).statusCode, 200);
  const l1 = (await call("learning/lessons/lesson-rollback-1/publications", "PUT", { collection_id: "course-rollback", number: 1, title: "First", content: "Body 1", references: "", base_revision: 0 }, "rollback-publish-1")).body.data as any;
  const l2 = (await call("learning/lessons/lesson-rollback-2/publications", "PUT", { collection_id: "course-rollback", number: 2, title: "Review", content: "Body 2", references: "", base_revision: 0 }, "rollback-publish-2")).body.data as any;
  assert.ok(l1?.content_version && l2?.content_version, "lessons published");
  // 已发布路线（AI 路线生成的质量证据在 5.3/24 样本报告，此处只固定发布结果）。
  const fx = routeFixture(), routeId = "plan-rollback", now = new Date().toISOString();
  await runtime.repository.learningRoutes.saveLearningRoute({ ...owner, id: routeId, revision: 1, publishedVersion: 1, status: "active", brief: fx.brief, document: fx.document, updatedAt: now }, 0);
  await runtime.repository.learningRoutes.insertLearningRouteVersion({ ...owner, routeId, version: 1, brief: fx.brief, document: fx.document, digest: "d".repeat(64), createdAt: now });
  await runtime.repository.learningRoutes.insertRouteLessonLink({ ...owner, routeId, number: 1, lessonId: "lesson-rollback-1", routeVersion: 1, firstContentVersion: l1.content_version });
  await runtime.repository.learningRoutes.insertRouteLessonLink({ ...owner, routeId, number: 2, lessonId: "lesson-rollback-2", routeVersion: 1, firstContentVersion: l2.content_version });
  const base = (await call("today")).body.data.business_date as string;
  const scheduleInput = async (items: unknown[], key: string) => {
    const current = (await call(`goals/${goal.id}`)).body.data as any;
    return call("learning/schedules", "POST", {
      goal_id: goal.id, goal_base_version: current.version, route_id: routeId, route_version: 1,
      period_start: base, period_end: addDays(base, 6), available_daily_minutes: 60, available_weekly_minutes: 300, items,
    }, key);
  };
  const draft = (await scheduleInput([{ id: "it-rollback-1", lesson_number: 1, purpose: "learn", scheduled_for: base, estimated_minutes: 15 }], "rollback-schedule-draft")).body.data as any;
  assert.ok(draft?.id, "schedule draft created");
  const confirmed = await call(`learning/schedules/${draft.id}/confirm`, "POST", { base_version: draft.version, goal_base_version: draft.goal_version }, "rollback-schedule-confirm");
  assert.equal(confirmed.statusCode, 200, JSON.stringify(confirmed.body));
  const task = (confirmed.body.data as any).tasks[0];
  assert.equal(task.lesson_source.content_version, l1.content_version, "任务锚定已发布正文版本");
  return { goal, base, routeId, task, contentVersion: l1.content_version, scheduleInput };
}

test("7.1 回退：core 关闭新入口后历史可读、联合完成与普通执行可用、手动链可继续，恢复 full 数据完好", async () => {
  const f = await fixture("full");
  const { call, setScope } = f;
  const { goal, base, routeId, task, contentVersion, scheduleInput } = await seedScheduledLesson(f);
  assert.equal((await call(`learning/scheduled-tasks/${task.id}`)).statusCode, 200);

  await setScope("core");
  assert.equal(((await call("public/config")).body.data as any).runtime_scope, "core");

  // 1) 新入口诚实拒绝：AI 生成、课程创作/发布与 AI 新命令 503，提示保留历史/取消/回执。
  for (const [path, method] of [
    ["learning/work", "POST"], [`learning/routes/${routeId}`, "PUT"],
    ["learning/collections/course-rollback", "PUT"], ["learning/lessons/lesson-rollback-1/publications", "PUT"],
    ["plan-runs", "POST"], ["coach-runs", "POST"], ["review-runs", "POST"], ["change-proposal-runs", "POST"],
  ] as const) {
    const r = await call(path, method, {}, "rollback-closed-" + path.replace(/[^a-z]+/gi, "-"));
    assert.equal(r.statusCode, 503, path + JSON.stringify(r.body));
    assert.equal(r.body.code, "LIGHTTICK_CAPABILITY_UNAVAILABLE", path);
    assert.match(String(r.body.message), /History, cancellation and receipt lookup remain available/, path);
  }

  // 2) 历史可读：今日、来源锚定、路线排期、已发布课节、计划与手动计划列表均不受影响。
  const today = (await call("today")).body.data as any;
  assert.ok([...today.tasks, ...(today.primary_task ? [today.primary_task] : [])].some((t: any) => t.id === task.id), "今日仍显示已确认任务");
  const detail = (await call(`learning/scheduled-tasks/${task.id}`)).body.data as any;
  assert.equal(detail.lesson_source.content_version, contentVersion, "回退不抹除来源锚定");
  assert.equal((await call(`learning/schedules?goal_id=${goal.id}&route_id=${routeId}`)).statusCode, 200);
  assert.equal((await call("learning/lessons/lesson-rollback-1")).statusCode, 200);
  assert.equal((await call(`plans?goal_id=${goal.id}`)).statusCode, 200);
  assert.equal((await call("manual-plans")).statusCode, 200);

  // 3) 普通执行：显式「学完并完成本次安排」联合完成在 core 下可用，幂等重放一致。
  const completeBody = { base_version: task.version, lesson_id: "lesson-rollback-1", content_version: contentVersion, completion_base_revision: 0 };
  const done = await call(`learning/scheduled-tasks/${task.id}/complete`, "POST", completeBody, "rollback-joint-complete");
  assert.equal(done.statusCode, 200, JSON.stringify(done.body));
  assert.equal((done.body.data as any).learning.completed, true);
  assert.equal((done.body.data as any).task.status, "completed");
  const replay = await call(`learning/scheduled-tasks/${task.id}/complete`, "POST", completeBody, "rollback-joint-complete");
  assert.equal(replay.statusCode, 200);
  assert.deepEqual(replay.body.data, done.body.data, "同 key 重放返回原结果");
  assert.equal(((await call("learning-library/lesson-rollback-1/private")).body.data as any).state.completed, true, "私人学习事实保留");
  const after = (await call("today")).body.data as any;
  assert.ok(after.completed_tasks.some((t: any) => t.id === task.id), "完成态在今日可读");

  // 4) 手动路径：core 下手动计划创建/确认/普通任务完成照常。
  const manual = (await call("manual-plans", "POST", {
    title: "Core manual plan", completion_criteria: "", period_start: base, period_end: addDays(base, 6),
    tasks: [{ id: "manual-rollback-task-1", title: "Plain manual task", scheduled_for: base, estimated_minutes: 15, completion_criteria: "", guidance: "" }],
  }, "rollback-manual-create")).body.data as any;
  assert.ok(manual?.id, "core 下手动计划可创建");
  const manualConfirmed = await call(`manual-plans/${manual.id}/confirm`, "POST", { base_version: manual.version, goal_base_version: manual.goal_version }, "rollback-manual-confirm");
  assert.equal(manualConfirmed.statusCode, 200, JSON.stringify(manualConfirmed.body));
  const plain = (manualConfirmed.body.data as any).tasks[0];
  const plainDone = await call(`tasks/${plain.id}/complete`, "POST", { base_version: plain.version }, "rollback-plain-complete");
  assert.equal(plainDone.statusCode, 200, JSON.stringify(plainDone.body));
  assert.equal((plainDone.body.data as any).status, "completed");

  // 5) 手动排期链在 core 下可继续：学完第 1 课后为它安排复习并确认（复习已学课节是真实手动链）。
  const draft2Response = await scheduleInput([{ id: "it-rollback-review-1", lesson_number: 1, purpose: "review", scheduled_for: addDays(base, 1), estimated_minutes: 20 }], "rollback-core-draft-2");
  const draft2 = draft2Response.body.data as any;
  assert.ok(draft2?.id, "core 下手动排期草案可用: " + JSON.stringify(draft2Response.body));
  const confirmed2 = await call(`learning/schedules/${draft2.id}/confirm`, "POST", { base_version: draft2.version, goal_base_version: draft2.goal_version }, "rollback-core-confirm-2");
  assert.equal(confirmed2.statusCode, 200, JSON.stringify(confirmed2.body));
  assert.equal((confirmed2.body.data as any).tasks.length, 1);

  // 6) 恢复 full：门重新打开（不再 503），既有数据完好。
  await setScope("full");
  const reopened = await call("learning/work", "POST", {}, "rollback-reopen-probe");
  assert.notEqual(reopened.statusCode, 503, "恢复 full 后新入口不再被 scope 拒绝");
  assert.notEqual(reopened.body.code, "LIGHTTICK_CAPABILITY_UNAVAILABLE");
  const restored = (await call("today")).body.data as any;
  assert.ok(restored.completed_tasks.some((t: any) => t.id === task.id), "恢复后完成历史仍在");
  assert.equal(((await call(`learning/scheduled-tasks/${task.id}`)).body.data as any).lesson_source.content_version, contentVersion);
});