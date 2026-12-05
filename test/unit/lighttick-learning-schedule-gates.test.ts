import test from "node:test";
import assert from "node:assert/strict";
import { InMemoryLightTickRepository } from "../../src/testing/in-memory-lighttick-repository.ts";
import { InMemoryJobQueue } from "../../src/infrastructure/queue/bullmq/in-memory-queue.ts";
import { NativeLearningService } from "../../src/modules/lighttick/learning/native-learning.service.ts";
import { LearningRouteService } from "../../src/modules/lighttick/learning/learning-route.service.ts";
import { LearningSchedulingService } from "../../src/modules/lighttick/learning/learning-scheduling.service.ts";
import { LearningWorkService } from "../../src/modules/lighttick/learning/learning-work.service.ts";
import { LearningWorkRunner } from "../../src/modules/lighttick/learning/learning-work.runner.ts";
import { LightTickTaskService } from "../../src/modules/lighttick/lighttick-task.service.ts";
import { LightTickGoalService } from "../../src/modules/lighttick/lighttick-goal.service.ts";
import { ManualPlanningService } from "../../src/modules/lighttick/manual/manual-planning.service.ts";
import { routeFixture } from "../support/learning-route-fixture.ts";

// 5.2 专项回归：来源/依赖/日期/负荷验证、模型关闭门、失败恢复，
// 以及「结构草案 / 正文发布 / 正式日期承诺」三态区分（AC01/AC11/AC13 口径）。
const owner = { appId: "lighttick" as const, userId: "sched-gates-alice" };
const routeId = "plan-sched-gates";
const lessonId1 = "lesson-sched-1";
const lessonId2 = "lesson-sched-2";
const day = "2026-11-16";
const clock = () => new Date(day + "T08:00:00Z");

function expectError(statusCode: number, message: RegExp) {
  return (error: any) => {
    assert.equal(error.statusCode, statusCode, `unexpected status for: ${error.message}`);
    assert.match(String(error.message), message);
    return true;
  };
}

async function setup(linkSecond = true) {
  const repo = new InMemoryLightTickRepository();
  const learning = new NativeLearningService(repo, true, clock);
  const tasks = new LightTickTaskService(repo, clock);
  const goals = new LightTickGoalService(repo, clock);
  const manual = new ManualPlanningService(repo, clock);
  const fx = routeFixture();

  await learning.saveCollection(owner, "course-sched", { base_revision: 0, title: "Course", archived: false }, "sched-collection");
  const l1 = await learning.publish(owner, lessonId1,
    { base_revision: 0, collection_id: "course-sched", number: 1, title: "First", content: "Body 1", references: "" }, "sched-publish-1");
  const l2 = await learning.publish(owner, lessonId2,
    { base_revision: 0, collection_id: "course-sched", number: 2, title: "Review", content: "Body 2", references: "" }, "sched-publish-2");
  await repo.learningRoutes.saveLearningRoute({ ...owner, id: routeId, revision: 1, publishedVersion: 1,
    status: "active", brief: fx.brief, document: fx.document, updatedAt: clock().toISOString() }, 0);
  await repo.learningRoutes.insertLearningRouteVersion({ ...owner, routeId, version: 1, brief: fx.brief,
    document: fx.document, digest: "d".repeat(64), createdAt: clock().toISOString() });
  await repo.learningRoutes.insertRouteLessonLink({ ...owner, routeId, number: 1, lessonId: lessonId1,
    routeVersion: 1, firstContentVersion: l1.content_version });
  if (linkSecond) {
    await repo.learningRoutes.insertRouteLessonLink({ ...owner, routeId, number: 2, lessonId: lessonId2,
      routeVersion: 1, firstContentVersion: l2.content_version });
  }
  const goal = await goals.create(owner, { title: "Learn the course", constraints: {} });

  const scheduling = (continuationAvailable = async () => false) =>
    new LearningSchedulingService(learning, tasks, async () => {}, continuationAvailable);
  const item = (n: number, over: Record<string, unknown> = {}) => ({
    id: `it-${n}-${Math.random().toString(36).slice(2, 8)}`, lesson_number: n, purpose: "learn" as const,
    scheduled_for: "2026-11-17", estimated_minutes: 15, ...over });
  const input = (items: unknown[], over: Record<string, unknown> = {}) => ({
    goal_id: goal.id, goal_base_version: goal.version, route_id: routeId, route_version: 1,
    period_start: day, period_end: "2026-11-22", available_daily_minutes: 60, available_weekly_minutes: 300,
    items, ...over });

  return { repo, learning, tasks, goals, manual, scheduling, goal, item, input,
    contentVersion: l1.content_version };
}

test("5.2 模型关闭门：接续开启但自动接续不可用时草案与确认都拒绝且不落日期任务", async () => {
  const { repo, scheduling, item, input } = await setup();
  await assert.rejects(
    () => scheduling(async () => false).draft(owner, "gate-draft-0001",
      input([item(1)], { learning_continuation: { enabled: true } })),
    expectError(503, /Automatic learning continuation is unavailable/));
  assert.equal((await repo.listTasks(owner)).length, 0);

  const ok = await scheduling(async () => true).draft(owner, "gate-draft-0002",
    input([item(1)], { learning_continuation: { enabled: true } }));
  await assert.rejects(
    () => scheduling(async () => false).confirm(owner, ok.id, "gate-confirm-0001",
      { base_version: ok.version, goal_base_version: ok.goal_version }),
    expectError(503, /Automatic learning continuation is unavailable/));
  assert.equal((await repo.listTasks(owner)).length, 0, "被拒的确认不得物化日期任务");

  await scheduling(async () => true).confirm(owner, ok.id, "gate-confirm-0002",
    { base_version: ok.version, goal_base_version: ok.goal_version });
  assert.equal((await repo.listTasks(owner)).length, 1);
});

test("5.2 模型关闭门：未开启自动接续时不受该门影响，手动排期照常", async () => {
  const { repo, scheduling, item, input } = await setup();
  const draft = await scheduling(async () => false).draft(owner, "gate-draft-0003", input([item(1)]));
  const confirmed = await scheduling(async () => false).confirm(owner, draft.id, "gate-confirm-0003",
    { base_version: draft.version, goal_base_version: draft.goal_version });
  assert.equal(confirmed.tasks.length, 1);
  assert.equal((await repo.listTasks(owner)).length, 1);
});

test("5.2 三态区分：结构草案不落日期任务、正文未发布不可排期、确认后才成为正式日期承诺", async () => {
  const { repo, scheduling, item, input, contentVersion } = await setup(false);
  const draft = await scheduling().draft(owner, "tri-draft-0001", input([item(1)]));
  assert.equal((await repo.listTasks(owner)).length, 0, "结构草案阶段不得产生正式日期任务");

  // 课节 2 有蓝图（结构）但未挂接已发布正文 → 不可进入排期
  await assert.rejects(
    () => scheduling().draft(owner, "tri-draft-0002", input([item(2)])),
    expectError(422, /Publish this lesson body before scheduling it/));

  const confirmed = await scheduling().confirm(owner, draft.id, "tri-confirm-0001",
    { base_version: draft.version, goal_base_version: draft.goal_version });
  const tasks = await repo.listTasks(owner);
  assert.equal(tasks.length, 1);
  assert.equal(tasks[0].lessonSource?.content_version, contentVersion, "正式日期承诺锚定已发布正文版本");
  assert.equal(confirmed.tasks[0].lesson_source?.content_version, contentVersion);
});

test("5.2 AC11：缺时长/缺日期的学习承诺保留为可恢复草案，不能确认为正式日期承诺", async () => {
  const { repo, manual, contentVersion } = await setup();
  const target = { kind: "plan" as const, plan_id: routeId, lesson_no: 1, route_version: 1,
    lesson_id: lessonId1, content_version: contentVersion, purpose: "learn" as const };
  const draft = {
    title: "Learn lesson 1", completion_criteria: "", period_start: day, period_end: "2026-11-22",
    tasks: [{ id: "m-1", title: "Learn lesson 1", scheduled_for: day, estimated_minutes: null,
      completion_criteria: "", guidance: "", learning_target: target }],
  };
  const created = await manual.create(owner, "ac11-create", draft);
  assert.equal((await repo.listTasks(owner)).length, 0);
  await assert.rejects(
    () => manual.confirm(owner, created.id, "ac11-confirm",
      { base_version: created.version, goal_base_version: created.goal_version }),
    expectError(422, /A learning commitment needs a reviewed date and a confirmed duration/));
  assert.equal((await repo.listTasks(owner)).length, 0, "缺时长承诺不得变成日期任务");
  assert.ok(await manual.get(owner, created.id), "缺时长的草案必须保留为可恢复草稿");
});

test("5.2 日期验证：过去日期的安排被拒绝", async () => {
  const { scheduling, item, input } = await setup();
  await assert.rejects(
    () => scheduling().draft(owner, "date-draft-0001",
      input([item(1, { scheduled_for: "2026-11-12" })], { period_start: "2026-11-10" })),
    expectError(422, /Schedule lessons from the account's current business day onward/));
});

test("5.2 负荷验证：超出可用日/周 80% 的草案被拒绝", async () => {
  const { scheduling, item, input } = await setup();
  await assert.rejects(
    () => scheduling().draft(owner, "cap-draft-0001",
      input([item(1, { scheduled_for: "2026-11-17" }), item(2, { scheduled_for: "2026-11-17" })],
        { available_daily_minutes: 20 })),
    expectError(422, /exceed 80% of the available day or week/));
});

// —— 失败恢复（schedule_draft 生成链路） ——

const validSuggestion = JSON.stringify({ items: [
  { lesson_number: 1, purpose: "learn", scheduled_for: "2026-11-18", estimated_minutes: 15 }] });

async function workSetup(llm: any, opts: { suggestions?: () => boolean; personal?: boolean } = {}) {
  const base = await setup();
  const queue = new InMemoryJobQueue();
  const routes = new LearningRouteService(base.learning);
  const work = new LearningWorkService(routes, queue, () => true, opts.suggestions ?? (() => true));
  const runner = new LearningWorkRunner(work, llm, {
    readFile: async () => { throw Error("Unexpected owner file"); },
    fetchUrl: async () => { throw Error("Unexpected external fetch"); },
  });
  if (opts.personal) {
    await base.repo.personalModels.save(owner,
      { mode: "personal", revision: 1, base_url: null, model_name: "m", secret: null, updated_at: null }, 0);
  }
  const request = (key: string) => work.create(owner, {
    kind: "schedule_draft", route_id: routeId, base_revision: 1,
    schedule: { goal_id: base.goal.id, goal_base_version: base.goal.version, period_start: "2026-11-17",
      period_end: "2026-11-22", available_daily_minutes: 60, available_weekly_minutes: 300 },
  }, key);
  return { ...base, work, runner, request };
}

test("5.2 失败恢复：平台生成失败进入重排队，重试原请求后成功", async () => {
  let calls = 0;
  const llm = { complete: async () => {
    calls++;
    if (calls === 1) throw Error("provider dropped");
    return { text: validSuggestion, provider: "synthetic", providerModel: "fixture" };
  } };
  const f = await workSetup(llm);
  const created = await f.request("work-rec-1");
  await f.runner.execute(owner, created.id);
  let done = await f.work.read(owner, created.id);
  assert.equal(done.status, "queued", "非个人模型的平台故障应重排队");
  assert.equal(done.error_code, "LEARNING_PROVIDER_UNAVAILABLE");
  assert.equal(done.output, null, "失败时不得把半成品当产出");
  assert.equal(done.attempt, 1);

  await f.runner.execute(owner, created.id);
  done = await f.work.read(owner, created.id);
  assert.equal(done.status, "succeeded");
  assert.equal(done.error_code, null);
  assert.equal(calls, 2);
  assert.equal(done.attempt, 2);
});

test("5.2 失败恢复：个人模型失败不重排队，诚实保留失败状态", async () => {
  const llm = { complete: async () => { throw Error("personal provider down"); } };
  const f = await workSetup(llm, { personal: true });
  const created = await f.request("work-rec-2");
  await f.runner.execute(owner, created.id);
  const done = await f.work.read(owner, created.id);
  assert.equal(done.status, "failed", "个人模型失败不走平台重试");
  assert.equal(done.error_code, "LEARNING_PROVIDER_UNAVAILABLE");
  assert.equal(done.attempt, 1);
});

test("5.2 失败恢复：无效建议产出判失败不重试，原始请求保留在工单上", async () => {
  const llm = { complete: async () => ({
    text: JSON.stringify({ items: [
      { lesson_number: 3, purpose: "learn", scheduled_for: "2026-11-18", estimated_minutes: 15 }] }),
    provider: "synthetic", providerModel: "fixture" }) };
  const f = await workSetup(llm);
  const created = await f.request("work-rec-3");
  await f.runner.execute(owner, created.id);
  const done = await f.work.read(owner, created.id);
  assert.equal(done.status, "failed");
  assert.equal(done.error_code, "LEARNING_OUTPUT_INVALID");
  assert.equal(done.output, null);
  const raw = await f.work.store.get(owner, created.id);
  assert.equal(raw?.input.schedule.options.goal_id, f.goal.id, "原始请求保留在工单上");
  assert.equal(raw?.input.schedule.options.period_start, "2026-11-17");
});

test("5.2 AC13：AI 排期关闭时生成被拒但手动排期与执行可继续", async () => {
  const llm = { complete: async () => ({ text: validSuggestion, provider: "synthetic", providerModel: "fixture" }) };
  const f = await workSetup(llm, { suggestions: () => false });
  await assert.rejects(
    () => f.request("work-off-1"),
    expectError(503, /AI scheduling suggestions are unavailable/));
  // 手动链路不受影响
  const draft = await f.scheduling(async () => false).draft(owner, "off-manual-draft-1", f.input([f.item(1)]));
  const confirmed = await f.scheduling(async () => false).confirm(owner, draft.id, "off-manual-confirm",
    { base_version: draft.version, goal_base_version: draft.goal_version });
  assert.equal(confirmed.tasks.length, 1);
  assert.equal((await f.repo.listTasks(owner)).length, 1);
});
