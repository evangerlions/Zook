import test from "node:test";
import assert from "node:assert/strict";
import { createApplication } from "../../src/app.module.ts";
import { InMemoryDatabase } from "../../src/testing/in-memory-database.ts";
import { buildDefaultSeed } from "../../src/infrastructure/database/prisma/default-seed.ts";
import { NativeLearningService } from "../../src/modules/lighttick/learning/native-learning.service.ts";
import { routeFixture } from "../support/learning-route-fixture.ts";

// connect-learning-plans-to-today 8.4 脚本化纵向旅程（替代 6.3 功能维度，不宣称真实留存）。
// 跨 D0/D+1/D+2 三个业务日模拟会话：任务可找到、材料可打开、中断可继续（私人笔记/位置保存后恢复）、
// 调整反馈（普通任务改期）、历史完成保留。课程任务拒绝 defer/reschedule（固定单元），调整走普通任务。
// 服务端时钟不前进：多业务日以排期日期 + 历史保留表达，非真实跨天会话。
async function fixture() {
  const seed = buildDefaultSeed(undefined, { includeLightTick: true });
  seed.appUsers.push({ id: "journey-user_alice", appId: "lighttick", userId: "user_alice", status: "ACTIVE", accountRegion: "UNKNOWN", joinedAt: new Date().toISOString() });
  const app = await createApplication({ seed, lighttickEnabled: true, appEnvironment: "test", databaseFactory: s => new InMemoryDatabase(s) });
  await app.services.appConfigService.setValue("lighttick", "admin.delivery_config", JSON.stringify({ enabled: true, settings: { runtimeScope: "full" } }));
  const token = app.services.tokenService.issueAccessToken("user_alice", "lighttick");
  const call = (pathAndQuery: string, method = "GET", body?: unknown, key = "journey-original-request") => {
    const [path, qs] = pathAndQuery.split("?");
    return app.app.handle({ method, path: "/api/v1/lighttick/" + path, query: qs ? Object.fromEntries(new URLSearchParams(qs)) : undefined, body, headers: { authorization: "Bearer " + token, "x-app-id": "lighttick", "x-lighttick-task-schema": "2", "idempotency-key": key } });
  };
  const runtime = app.services.lighttickRuntime!;
  runtime.nativeLearning = new NativeLearningService(runtime.repository, true);
  return { call, runtime };
}

const addDays = (day: string, n: number) => new Date(Date.parse(day + "T00:00:00Z") + n * 86400000).toISOString().slice(0, 10);

test("8.4 纵向旅程：跨三个业务日任务可找到/材料可打开/中断可继续/调整反馈/历史保留", async () => {
  const f = await fixture();
  const { call, runtime } = f;
  const owner = { appId: "lighttick" as const, userId: "user_alice" };
  const checks: string[] = [];
  const ok = (name: string, cond: boolean, detail?: unknown) => {
    checks.push(name);
    assert.ok(cond, name + (detail === undefined ? "" : " " + JSON.stringify(detail)));
  };

  const goal = (await call("goals", "POST", { title: "Longitudinal journey goal", constraints: {} }, "journey-goal")).body.data as any;
  await call("learning/collections/course-journey", "PUT", { title: "Journey course", archived: false, base_revision: 0 }, "journey-collection");
  const l1 = (await call("learning/lessons/lesson-journey-1/publications", "PUT", { collection_id: "course-journey", number: 1, title: "First", content: "Body 1", references: "", base_revision: 0 }, "journey-pub-1")).body.data as any;
  const l2 = (await call("learning/lessons/lesson-journey-2/publications", "PUT", { collection_id: "course-journey", number: 2, title: "Second", content: "Body 2", references: "", base_revision: 0 }, "journey-pub-2")).body.data as any;
  const fx = routeFixture(), routeId = "plan-journey", now = new Date().toISOString();
  await runtime.repository.learningRoutes.saveLearningRoute({ ...owner, id: routeId, revision: 1, publishedVersion: 1, status: "active", brief: fx.brief, document: fx.document, updatedAt: now }, 0);
  await runtime.repository.learningRoutes.insertLearningRouteVersion({ ...owner, routeId, version: 1, brief: fx.brief, document: fx.document, digest: "d".repeat(64), createdAt: now });
  await runtime.repository.learningRoutes.insertRouteLessonLink({ ...owner, routeId, number: 1, lessonId: "lesson-journey-1", routeVersion: 1, firstContentVersion: l1.content_version });
  await runtime.repository.learningRoutes.insertRouteLessonLink({ ...owner, routeId, number: 2, lessonId: "lesson-journey-2", routeVersion: 1, firstContentVersion: l2.content_version });

  const base = (await call("today")).body.data.business_date as string;
  const d1 = addDays(base, 1), d2 = addDays(base, 2);
  const schedule = async (items: unknown[], key: string, start = base, end = d2) => {
    const current = (await call(`goals/${goal.id}`)).body.data as any;
    const draftRes = await call("learning/schedules", "POST", {
      goal_id: goal.id, goal_base_version: current.version, route_id: routeId, route_version: 1,
      period_start: start, period_end: end, available_daily_minutes: 60, available_weekly_minutes: 300, items,
    }, key);
    const draft = draftRes.body.data as any;
    assert.ok(draft?.id, "草案创建失败: " + JSON.stringify(draftRes.body));
    const confirmed = await call(`learning/schedules/${draft.id}/confirm`, "POST", { base_version: draft.version, goal_base_version: draft.goal_version }, key + "-confirm");
    assert.equal(confirmed.statusCode, 200, JSON.stringify(confirmed.body));
    return (confirmed.body.data as any).tasks as any[];
  };

  // ── D0：排今日课 + 普通任务；找到、打开、中断、续、调整、完成 ──
  const [lessonTask] = await schedule([{ id: "it-journey-1", lesson_number: 1, purpose: "learn", scheduled_for: base, estimated_minutes: 15 }], "journey-schedule-d0");
  const manual = (await call("manual-plans", "POST", {
    title: "Journey manual plan", completion_criteria: "", period_start: base, period_end: d2,
    tasks: [{ id: "manual-journey-1", title: "Plain adjustable task", scheduled_for: base, estimated_minutes: 10, completion_criteria: "", guidance: "" }],
  }, "journey-manual")).body.data as any;
  const manualConfirmed = await call(`manual-plans/${manual.id}/confirm`, "POST", { base_version: manual.version, goal_base_version: manual.goal_version }, "journey-manual-confirm");
  const plainTask = (manualConfirmed.body.data as any).tasks[0];
  const today0 = (await call("today")).body.data as any;
  const ids0 = [...today0.tasks, ...(today0.primary_task ? [today0.primary_task] : [])].map((t: any) => t.id);
  ok("D0 课程任务可找到", ids0.includes(lessonTask.id));
  ok("D0 普通任务可找到", ids0.includes(plainTask.id));

  const material = (await call("learning/lessons/lesson-journey-1")).body.data as any;
  ok("D0 材料可打开", typeof material.content === "string" && material.content.length > 0);
  const priv0 = (await call(`learning/lessons/lesson-journey-1/private?content_version=${l1.content_version}`)).body.data as any;
  ok("D0 私人状态可读", priv0?.content_version === l1.content_version);

  // 中断：保存笔记与位置；续：重读恢复。
  const saved = await call("learning/lessons/lesson-journey-1/private", "POST", {
    content_version: l1.content_version, base_revision: priv0.notes_revision, action: "save",
    notes: "中断前笔记 marker", answers: [], draft_version: l1.content_version,
  }, "journey-save");
  ok("D0 中断保存笔记成功", saved.statusCode === 200, saved.body);
  const positioned = await call("learning/lessons/lesson-journey-1/private", "POST", {
    content_version: l1.content_version, base_revision: priv0.position_revision, action: "position", position: 42,
  }, "journey-position");
  ok("D0 中断保存位置成功", positioned.statusCode === 200, positioned.body);
  const privResume = (await call(`learning/lessons/lesson-journey-1/private?content_version=${l1.content_version}`)).body.data as any;
  ok("D0 中断后笔记可恢复", String(privResume.notes).includes("中断前笔记 marker"));
  ok("D0 中断后位置可恢复", privResume.position === 42);

  // 调整反馈：普通任务改期到 D+1（课程任务拒绝改期，固定单元）。
  const deferred = await call(`tasks/${plainTask.id}/defer`, "POST", { target_date: d1, base_version: plainTask.version }, "journey-defer");
  ok("D0 普通任务改期成功", deferred.statusCode === 200, deferred.body);
  ok("D0 改期后状态/日期正确", (deferred.body.data as any).status === "deferred" && String((deferred.body.data as any).scheduled_date ?? (deferred.body.data as any).scheduled_for).slice(0, 10) === d1);
  const lessonDeferProbe = null; // 课程任务调整探针移至 D+1（见下），避免影响 D0 完成。

  // 完成今日课程任务；历史保留。
  const done = await call(`learning/scheduled-tasks/${lessonTask.id}/complete`, "POST", {
    base_version: lessonTask.version, lesson_id: "lesson-journey-1", content_version: l1.content_version, completion_base_revision: privResume.completion_revision,
  }, "journey-complete-d0");
  ok("D0 联合完成成功", done.statusCode === 200, done.body);
  const after0 = (await call("today")).body.data as any;
  ok("D0 完成态在今日可读", after0.completed_tasks.some((t: any) => t.id === lessonTask.id));

  // ── D+1：复习任务可找到/材料可打开；D0 完成历史保留 ──
  const [reviewTask] = await schedule([{ id: "it-journey-review", lesson_number: 1, purpose: "review", scheduled_for: d1, estimated_minutes: 20 }], "journey-schedule-d1", d1, d2);
  const reviewDetail = (await call(`learning/scheduled-tasks/${reviewTask.id}`)).body.data as any;
  ok("D+1 复习任务可找到", reviewDetail?.task?.id === reviewTask.id || reviewDetail?.id === reviewTask.id);
  const reviewDefer = await call(`tasks/${reviewTask.id}/defer`, "POST", { target_date: d2, base_version: reviewTask.version }, "journey-review-defer");
  const reviewAfter = (await call(`learning/scheduled-tasks/${reviewTask.id}`)).body.data as any;
  ok("D+1 课程任务调整不抹来源锚定", (reviewAfter?.lesson_source ?? reviewAfter?.task?.lesson_source)?.content_version === l1.content_version, reviewDefer.body);
  const privD1 = (await call(`learning/lessons/lesson-journey-1/private?content_version=${l1.content_version}`)).body.data as any;
  ok("D+1 材料/私人状态可打开", privD1?.content_version === l1.content_version);
  ok("D+1 保留 D0 完成事实", privD1.completed === true);
  ok("D+1 保留 D0 中断笔记", String(privD1.notes).includes("中断前笔记 marker"));
  const todayStill = (await call("today")).body.data as any;
  ok("D+1 排期不抹 D0 完成历史", todayStill.completed_tasks.some((t: any) => t.id === lessonTask.id));

  // ── D+2：练习任务可找到/材料可打开；历史仍保留 ──
  const [practiceTask] = await schedule([{ id: "it-journey-practice", lesson_number: 1, purpose: "apply", scheduled_for: d2, estimated_minutes: 20 }], "journey-schedule-d2", d2, addDays(base, 6));
  const practiceDetail = (await call(`learning/scheduled-tasks/${practiceTask.id}`)).body.data as any;
  ok("D+2 练习任务可找到", practiceDetail?.task?.id === practiceTask.id || practiceDetail?.id === practiceTask.id);
  const material2 = (await call("learning/lessons/lesson-journey-2")).body.data as any;
  ok("D+2 材料可打开", typeof material2.content === "string" && material2.content.length > 0);
  const privD2 = (await call(`learning/lessons/lesson-journey-1/private?content_version=${l1.content_version}`)).body.data as any;
  ok("D+2 仍保留 D0 完成与笔记", privD2.completed === true && String(privD2.notes).includes("中断前笔记 marker"));

  assert.ok(checks.length >= 18, "旅程检查点数量");
});