import assert from "node:assert/strict";
import test, { after } from "node:test";
import { Pool } from "pg";
import { runPostgresMigrations } from "../../src/infrastructure/database/postgres/migrate.ts";
import { PostgresLightTickRepository } from "../../src/infrastructure/database/postgres/postgres-lighttick-repository.ts";
import { LightTickCaseCatalog } from "../../src/modules/lighttick/cases/case-catalog.ts";
import { currentCaseExample } from "../../src/modules/lighttick/cases/case-reference.ts";
import { LightTickGoalService } from "../../src/modules/lighttick/lighttick-goal.service.ts";
import { LightTickPlanService } from "../../src/modules/lighttick/lighttick-plan.service.ts";
import { ManualPlanningService } from "../../src/modules/lighttick/manual/manual-planning.service.ts";
import { LightTickPlanningService } from "../../src/modules/lighttick/planning/planning.service.ts";
import { LightTickAiRunner } from "../../src/modules/lighttick/ai/lighttick-ai-runner.ts";
import { InMemoryJobQueue } from "../../src/infrastructure/queue/bullmq/in-memory-queue.ts";
import { NativeLearningService } from "../../src/modules/lighttick/learning/native-learning.service.ts";
import { LearningRouteService } from "../../src/modules/lighttick/learning/learning-route.service.ts";
import { LearningWorkService } from "../../src/modules/lighttick/learning/learning-work.service.ts";
import { LearningWorkRunner } from "../../src/modules/lighttick/learning/learning-work.runner.ts";
import { buildDefaultSeed } from "../../src/infrastructure/database/prisma/default-seed.ts";
import { createApplication } from "../support/create-test-application.ts";

const connectionString = process.env.LIGHTTICK_TEST_DATABASE_URL;
if (!connectionString) throw new Error("Use a disposable LIGHTTICK_TEST_DATABASE_URL");
await runPostgresMigrations({ connectionString, log: () => {} });
const pool = new Pool({ connectionString, max: 8 });
after(() => pool.end());
const repository = new PostgresLightTickRepository(pool);
const clock = () => new Date("2026-12-02T05:00:00.000Z");
const today = "2026-12-02";
const owner = (userId: string) => ({ appId: "lighttick" as const, userId });
const author = owner("case-author");
const reader = owner("case-reader");
const moderator = new LightTickCaseCatalog(repository, clock);
await repository.deleteOwnerData(author);
await repository.deleteOwnerData(reader);
const details = {
  title: "使用练习回顾提升稳定性", description: "一周内核对输出", level: "入门", attribution: "练习作者",
  method: "每次练习先复现输出，再记录一条可验证的改进。", share_method: true, recommend: false,
  visibility: "discoverable", include_lessons: false,
};

async function publish(kind: "plan" | "course", source_id: string, fields = details) {
  const id = String((await moderator.command(author, "save-" + kind, "create", "", { kind, source_id })).id);
  await moderator.command(author, "edit-" + kind, "edit", id, { base_revision: 1, details: fields });
  const preview = await moderator.preview(author, id);
  assert.equal(preview.snapshot.content.kind, kind);
  await assert.rejects(moderator.detail(id), { statusCode: 404 });
  await assert.rejects(moderator.preview(reader, id), { statusCode: 404 });
  const body = { base_revision: 2, reviewed: true, preview_hash: preview.preview_hash };
  await assert.rejects(moderator.command(author, "submit-no-" + kind, "submit", id, body), { statusCode: 403 });
  await assert.rejects(moderator.command(author, "submit-stale-" + kind, "submit", id, { ...body, preview_hash: "wrong" },
    async () => true), { statusCode: 409 });
  await moderator.command(author, "submit-" + kind, "submit", id, body, async () => true);
  await assert.rejects(moderator.detail(id), { statusCode: 404 });
  assert.ok((await moderator.moderationQueue("pending", "")).items.some(item => item.id === id));
  await moderator.moderate(id, 3, "approve", "");
  return { id, version: 3 };
}

test("approved plans adopt as a private draft, enforce version and keep already confirmed work after withdrawal", async () => {
  const goal = await new LightTickGoalService(repository, clock).create(author, { title: "private source title", constraints: {} });
  const plans = new LightTickPlanService(repository, clock);
  const proposed = await plans.createProposed(author, { goalId: goal.id, granularity: "week", periodStart: today,
    periodEnd: "2026-12-08", source: "ai", metadata: { instruction: "PRIVATE_INTERNAL_CONTEXT" },
    tasks: [{ title: "写一段可复核的内容", estimatedMinutes: 15, scheduledFor: today, completionCriteria: "记录输出" }] });
  await plans.confirm(author, proposed.id, proposed.version);
  const reference = await publish("plan", proposed.id);
  const snapshot = await moderator.detail(reference.id);
  assert.equal(snapshot.title, details.title);
  assert.equal(JSON.stringify(snapshot).includes("2026-12"), false);
  assert.equal(JSON.stringify(snapshot).includes("PRIVATE_INTERNAL_CONTEXT"), false);
  assert.equal(JSON.stringify(snapshot).includes(author.userId), false);
  assert.equal((await moderator.list("plan", "稳定性", "")).items[0]?.id, reference.id);
  const command = { version: 3, starts_on: today, weekdays: [3, 4, 5] };
  const result = await moderator.command(reader, "adopt-plan-accepted", "adopt", reference.id, command) as any;
  const retry = await moderator.command(reader, "adopt-plan-accepted", "adopt", reference.id, command);
  assert.deepEqual(retry, result);
  assert.equal((await repository.listTasks(reader)).length, 0);
  const manual = new ManualPlanningService(repository, clock);
  const confirmed = await manual.confirm(reader, result.draft.id, "confirm-case-draft", {
    base_version: result.draft.version, goal_base_version: result.draft.goal_version,
  });
  assert.equal(confirmed.status, "active");
  const pending = await moderator.command(reader, "adopt-plan-unconfirmed", "adopt", reference.id, command) as any;

  const planGoal = await new LightTickGoalService(repository, clock).create(reader, { title: "自己的目标", constraints: { weekly_available_minutes: 30 } });
  const planning = new LightTickPlanningService(repository, clock);
  const initial = await planning.command(reader, "create-case-learning-goal", "create", undefined, { goal_id: planGoal.id });
  const ready = await planning.command(reader, "set-case-constraints", "context", initial.session.id, {
    base_version: initial.session.version, fields: { period_start: { value: today, source: "user" }, period_end: { value: "2026-12-08", source: "user" } },
  });
  const input = { base_version: ready.session.version, context_revision: ready.session.contextRevision, deep_planning: true, source_case: reference };
  const generation = await planning.command(reader, "run-with-explicit-example", "drafts", ready.session.id, input);
  assert.deepEqual(generation.run?.inputContext.source_case, reference);
  let modelCalled = false;
  const runner = new LightTickAiRunner(repository, { complete: async request => {
    modelCalled = true;
    const prompt = request.messages[1]?.content as string;
    assert.match(prompt, /Borrow useful structure/);
    assert.match(prompt, /自己的目标/);
    assert.match(prompt, /每次练习先复现输出/);
    assert.doesNotMatch(prompt, /写一段可复核的内容|PRIVATE_INTERNAL_CONTEXT|练习作者/);
    const current = await moderator.privateDetail(author, reference.id);
    await moderator.command(author, "withdraw-plan", "withdraw", reference.id, { base_revision: current.revision });
    return { provider: "fake", providerModel: "fake", text: JSON.stringify({ tasks: [{ title: "记录自己的新结果", estimated_minutes: 10 }] }) };
  } }, clock);
  const generated = await runner.execute(reader, generation.run!.id, "week_plan");
  assert.ok(modelCalled);
  assert.equal(generated.status, "failed");
  assert.equal(generated.errorCode, "LIGHTTICK_PLANNING_STALE");
  await assert.rejects(moderator.detail(reference.id), { statusCode: 404 });
  assert.equal(await currentCaseExample(repository, reference, "plan"), undefined);
  await assert.rejects(manual.confirm(reader, pending.draft.id, "withdrawn-case-confirm", {
    base_version: pending.draft.version, goal_base_version: pending.draft.goal_version,
  }), { statusCode: 409 });
  assert.equal((await repository.listTasks(reader)).length, 1);
});

test("course links stay out of discovery and withdrawal retains only the reader’s own work", async () => {
  const routeId = "plan-case-course";
  const brief = { title: "私有课名", goal: "准备总结", level: "入门", minutes: 15, pacing: "self_paced" as const, lesson_count: 2 };
  const document = { prerequisites: "私人前置说明", stages: [{ title: "阶段", goal: "独立练习" }],
    lessons: [1, 2].map(number => ({ number, topic: "练习 " + number, goal: "形成记录", exercise: "自己的作业",
      assessment: "核对记录", minutes: 15, stage: 1, kind: "lesson" as const, requires: [] })) };
  await repository.learningRoutes.saveLearningRoute({ ...author, id: routeId, revision: 1,
    publishedVersion: 1, status: "active", brief, document, updatedAt: today }, 0);
  await repository.learningRoutes.insertLearningRouteVersion({ ...author, routeId, version: 1, brief, document, digest: "fixture", createdAt: today });
  await repository.saveLearningCollection({ ...author, id: routeId, moduleId: null, title: brief.title, description: "",
    revision: 1, archived: false, updatedAt: today }, 0);
  for (const number of [1, 2]) {
    const lessonId = "lesson-shared-" + number;
    const version = "a".repeat(64);
    await repository.saveNativeLesson({ ...author, id: lessonId, moduleId: null, collectionId: routeId, number,
      title: "练习 " + number, revision: 1, publishedVersion: version, archived: false, updatedAt: today }, 0);
    await repository.insertLessonPublication({ ...author, lessonId, contentVersion: version,
      content: "共享正文 " + number + "\n[演示](https://private.example/lesson) https://private.example/token", references: "PRIVATE_SOURCE",
      sourceUrl: "https://private.example/source", createdAt: today });
    await repository.learningRoutes.insertRouteLessonLink({ ...author, routeId, number, lessonId, routeVersion: 1, firstContentVersion: version });
  }
  await repository.saveLearningAuthority({ ...reader, module: "learning", phase: "zook", epoch: 1, revision: 1,
    readingEnabled: true, privateEnabled: true, manifestHash: null, sourceBinding: null, updatedAt: today }, 0);
  const reference = await publish("course", routeId, { ...details, visibility: "link", include_lessons: true });
  const preview = await moderator.detail(reference.id);
  assert.equal(preview.content.kind, "course");
  if (preview.content.kind === "course") {
    assert.match(preview.content.lessons[0]!.body!, /共享正文 1/);
    assert.equal(preview.content.lessons[1]?.body, undefined);
  }
  assert.deepEqual((await moderator.list("course", "", "")).items, []);
  const source = await currentCaseExample(repository, reference, "course");
  assert.ok(source?.method);
  assert.doesNotMatch(JSON.stringify(source), /共享正文|private\.example/);
  const work = new LearningWorkService(new LearningRouteService(new NativeLearningService(repository, true, clock)), new InMemoryJobQueue());
  const targetBrief = { ...brief, title: "我自己的课程", goal: "用自己的范例练习" };
  const targetDocument = { ...document, prerequisites: "一张空白纸",
    lessons: document.lessons.map((lesson, index) => ({ ...lesson, topic: "我的课次 " + lesson.number, kind: index === 1 ? "review" : "lesson" })) };
  const queued = await work.create(reader, { kind: "route_draft", route_id: "plan-case-adapted",
    base_revision: 0, brief: targetBrief, source_case: reference }, "queue-shared-course-draft");
  const runner = new LearningWorkRunner(work, { complete: async request => {
    const prompt = String(request.messages[1]?.content);
    assert.match(prompt, /Borrow useful structure/);
    assert.match(prompt, /我自己的课程/);
    assert.match(prompt, /每次练习先复现输出/);
    assert.doesNotMatch(prompt, /共享正文|私人前置说明|private\.example|练习作者/);
    return { provider: "fake", providerModel: "fake", text: JSON.stringify(targetDocument) };
  } }, {});
  const generated = await runner.execute(reader, queued.id);
  assert.equal(generated?.status, "succeeded");
  const outline = await work.read(reader, queued.id);
  assert.equal(outline.output?.brief.title, targetBrief.title);
  const { enrollment_id } = await moderator.command(reader, "join-shared-course", "adopt", reference.id, { version: 3 });
  const id = String(enrollment_id);
  const first = await moderator.enrollment(reader, id);
  assert.match(first.content?.lessons[1]?.body ?? "", /共享正文 2/);
  assert.doesNotMatch(JSON.stringify(first), /private\.example|PRIVATE_SOURCE|私人前置说明/);
  await assert.rejects(moderator.enrollment(author, id), { statusCode: 404 });
  await moderator.command(reader, "save-own-notes", "progress", id, {
    base_revision: first.revision, lesson: 2, notes: "个人笔记", answers: "个人答案", completed: true,
  });
  await moderator.moderate(reference.id, 3, "withdraw", "结束试点");
  assert.equal((await work.read(reader, queued.id)).output, null);
  await assert.rejects(work.adopt(reader, queued.id, { base_revision: outline.revision, base_route_revision: 0,
    expected_digest: outline.output_digest }, "adopt-withdrawn-course-outline"), { statusCode: 409 });
  const saved = await moderator.enrollment(reader, id);
  assert.equal(saved.content, null);
  assert.deepEqual(saved.lessons["2"], { notes: "个人笔记", answers: "个人答案", completed: true });
  await repository.deleteOwnerData(author);
  assert.deepEqual((await moderator.enrollment(reader, id)).lessons["2"], saved.lessons["2"]);
});

test("case app routes require signed-in membership and hide the pilot setting from public config", async () => {
  const seed = buildDefaultSeed(undefined, { includeLightTick: true });
  const principal = owner("user_alice");
  seed.appUsers.push({ id: "cases-http-member", ...principal, status: "ACTIVE", accountRegion: "GLOBAL", joinedAt: today });
  const config = seed.appConfigs.find(item => item.appId === "lighttick" && item.configKey === "admin.delivery_config")!;
  const raw = JSON.parse(config.configValue);
  raw.enabled = true;
  raw.settings = { ...raw.settings, runtimeScope: "full", casePilotAuthors: [principal.userId] };
  config.configValue = JSON.stringify(raw);
  const { app } = await createApplication({ seed, lighttickEnabled: true, lighttickRepository: repository });
  const headers = { "x-app-id": "lighttick", "x-client-platform": "web" };
  const configResponse = await app.handle({ path: "/api/v1/lighttick/public/config", method: "GET", headers });
  assert.equal(configResponse.statusCode, 200);
  assert.match(JSON.stringify(configResponse.body), /"case_catalog":true/);
  assert.doesNotMatch(JSON.stringify(configResponse.body), /casePilotAuthors|user_alice/);
  const anonymous = await app.handle({ path: "/api/v1/lighttick/cases", method: "GET", headers });
  assert.equal(anonymous.statusCode, 401);
  const alternatePath = await app.handle({ path: "/api/v1/%6cighttick/public/config", method: "GET", headers });
  assert.doesNotMatch(JSON.stringify(alternatePath.body), /casePilotAuthors|user_alice/);
});
