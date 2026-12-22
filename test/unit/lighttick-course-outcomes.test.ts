import test from "node:test";
import assert from "node:assert/strict";
import { InMemoryLightTickRepository } from "../../src/testing/in-memory-lighttick-repository.ts";
import { InMemoryJobQueue } from "../../src/infrastructure/queue/bullmq/in-memory-queue.ts";
import { NativeLearningService } from "../../src/modules/lighttick/learning/native-learning.service.ts";
import { LearningRouteService } from "../../src/modules/lighttick/learning/learning-route.service.ts";
import { LearningWorkService } from "../../src/modules/lighttick/learning/learning-work.service.ts";
import { LearningWorkRunner } from "../../src/modules/lighttick/learning/learning-work.runner.ts";
import {
  CourseOutcomesService,
  courseOutcomesOutput,
  resolvedOutcomes,
} from "../../src/modules/lighttick/learning/course-outcomes.ts";
import {
  courseDraftResult,
  courseGenerationContext,
  outcomesLessonBand,
} from "../../src/modules/lighttick/learning/learning-generation-context.ts";
import { courseDocument } from "../../src/modules/lighttick/learning/learning-route.validation.ts";
import { routeFixture } from "../support/learning-route-fixture.ts";

/**
 * 批次 3（AINovel 借鉴：目标先行 + 对话式目标澄清）：
 * 目标草案逐项确认（adopt/edit/drop）落 transcript 可回放；未确认目标不生成大纲；
 * F5——课数由目标范围决定（band 2..容量），weeks×sessions 只给容量与节奏，
 * 目标装不下整条缩范围（scoped_out 只能列真实目标句），不缩标题。
 */

const owner = { appId: "lighttick" as const, userId: "outcomes-owner" };
const routeId = "plan-outcomes-course";
const brief = routeFixture().brief;
const document = routeFixture().document;

const draftBody = (base: number, overrides: Record<string, unknown> = {}) => ({
  base_revision: base,
  audience: "刚入职的数据分析师",
  prerequisites: "会用表格做基本统计",
  outcomes: [
    { statement: "能独立完成一份周报的数据核对", bloom_process: "apply", bloom_knowledge: "procedural" },
    { statement: "能指出报表口径不一致的风险", bloom_process: "analyze", bloom_knowledge: "conceptual" },
    { statement: "能设计一份核对清单", bloom_process: "create", bloom_knowledge: "procedural" },
  ],
  ...overrides,
});

async function setup(llmText?: string) {
  const repo = new InMemoryLightTickRepository(), queue = new InMemoryJobQueue();
  const native = new NativeLearningService(repo, true);
  const routes = new LearningRouteService(native), work = new LearningWorkService(routes, queue);
  const llm = {
    complete: async () => ({ text: llmText ?? JSON.stringify(courseOutcomesFixture), provider: "synthetic", providerModel: "fixture" }),
  } as any;
  const runner = new LearningWorkRunner(work, llm, {
    readFile: async () => { throw Error("Unavailable owner file"); },
    fetchUrl: async () => { throw Error("Unexpected external fetch"); },
  });
  await routes.save(owner, routeId, { base_revision: 0, brief, document }, "route-save-0001");
  return { repo, native, routes, work, runner, llm, inbox: new CourseOutcomesService(native) };
}

const courseOutcomesFixture = {
  audience: "刚入职的数据分析师",
  prerequisites: "会用表格做基本统计",
  outcomes: [
    { statement: "能独立完成一份周报的数据核对", bloom_process: "apply", bloom_knowledge: "procedural" },
    { statement: "能指出报表口径不一致的风险", bloom_process: "analyze", bloom_knowledge: "conceptual" },
    { statement: "能设计一份核对清单", bloom_process: "create", bloom_knowledge: "procedural" },
  ],
};

test("an outcome draft becomes one confirmation question per outcome and the transcript replays in order", async () => {
  const f = await setup();
  assert.equal((await f.inbox.read(owner, routeId)).status, "absent");

  const saved = await f.inbox.saveDraft(owner, routeId, draftBody(0), "outcomes-save-0001", async () => {});
  assert.equal(saved.status, "draft");
  assert.equal(saved.questions.length, 3);
  assert.equal(saved.questions.every((q: { answered: boolean }) => !q.answered), true);

  const first = await f.inbox.answer(owner, routeId, { n: 1, decision: "adopt" }, "outcomes-answer-001", async () => {});
  assert.equal(first.status, "draft");
  assert.equal(first.transcript.length, 1);

  const second = await f.inbox.answer(owner, routeId, { n: 2, decision: "edit", statement: "能指出报表口径差异并给出改法" }, "outcomes-answer-002", async () => {});
  assert.equal(second.questions[1].result.statement, "能指出报表口径差异并给出改法");

  const done = await f.inbox.answer(owner, routeId, { n: 3, decision: "drop" }, "outcomes-answer-003", async () => {});
  assert.equal(done.status, "confirmed");
  assert.ok(done.confirmed_at);
  assert.equal(done.questions[2].result, null);
  assert.deepEqual(done.transcript.map((a: { n: number; decision: string }) => [a.n, a.decision]), [[1, "adopt"], [2, "edit"], [3, "drop"]]);

  // 确认记录可回放：同一份 transcript 再读不变。
  const replay = await f.inbox.read(owner, routeId);
  assert.deepEqual(replay.transcript, done.transcript);
  const record = await f.native.repository.getCourseOutcomes(owner, routeId);
  assert.equal(resolvedOutcomes(record!).length, 2);
  await assert.rejects(f.inbox.answer(owner, routeId, { n: 1, decision: "adopt" }, "outcomes-answer-004", async () => {}), (e: any) => e.statusCode === 409);
});

test("the draft cannot be replaced once confirmation has started", async () => {
  const f = await setup();
  await f.inbox.saveDraft(owner, routeId, draftBody(0), "outcomes-save-0001", async () => {});
  await assert.rejects(f.inbox.saveDraft(owner, routeId, draftBody(9), "outcomes-save-0002", async () => {}),
    (e: any) => e.statusCode === 409);
  await f.inbox.answer(owner, routeId, { n: 1, decision: "adopt" }, "outcomes-answer-001", async () => {});
  await assert.rejects(f.inbox.saveDraft(owner, routeId, draftBody(2), "outcomes-save-0003", async () => {}),
    (e: any) => /confirmation/.test(e.message) && e.statusCode === 409);
});

test("answers validate their question, decision and edit text", async () => {
  const f = await setup();
  await f.inbox.saveDraft(owner, routeId, draftBody(0), "outcomes-save-0001", async () => {});
  await assert.rejects(f.inbox.answer(owner, routeId, { n: 4, decision: "adopt" }, "outcomes-answer-001", async () => {}),
    (e: any) => e.statusCode === 422);
  await assert.rejects(f.inbox.answer(owner, routeId, { n: 1, decision: "merge" }, "outcomes-answer-002", async () => {}),
    (e: any) => e.statusCode === 422);
  await assert.rejects(f.inbox.answer(owner, routeId, { n: 1, decision: "edit" }, "outcomes-answer-003", async () => {}),
    (e: any) => e.statusCode === 422);
  await assert.rejects(f.inbox.saveDraft(owner, routeId, draftBody(0, { outcomes: [courseOutcomesFixture.outcomes[0]] }), "outcomes-save-0002", async () => {}),
    (e: any) => /two to five/.test(e.message) && e.statusCode === 422);
});

test("outline generation waits until every outcome question is confirmed", async () => {
  const f = await setup();
  await f.inbox.saveDraft(owner, routeId, draftBody(0), "outcomes-save-0001", async () => {});
  await assert.rejects(
    f.work.create(owner, { kind: "route_draft", route_id: routeId, base_revision: 1, brief }, "work-outline-0001"),
    (e: any) => /Confirm the course outcomes/.test(e.message) && e.statusCode === 409,
  );

  await f.inbox.answer(owner, routeId, { n: 1, decision: "adopt" }, "outcomes-answer-001", async () => {});
  await f.inbox.answer(owner, routeId, { n: 2, decision: "edit", statement: "能指出报表口径差异并给出改法" }, "outcomes-answer-002", async () => {});
  await f.inbox.answer(owner, routeId, { n: 3, decision: "drop" }, "outcomes-answer-003", async () => {});

  const created = await f.work.create(owner, { kind: "route_draft", route_id: routeId, base_revision: 1, brief }, "work-outline-0002");
  const row = await f.work.store.get(owner, created.id);
  assert.deepEqual(row!.input.outcomes.outcomes.map((o: { statement: string }) => o.statement), [
    "能独立完成一份周报的数据核对",
    "能指出报表口径差异并给出改法",
  ]);
  assert.equal(row!.input.outcomes.audience, "刚入职的数据分析师");
});

test("F5: the lesson count follows the outcome band, not weeks × sessions, and narrowing lists real outcome statements only", async () => {
  const weekly = { title: "核对课", goal: "独立核对周报", level: "Beginner", minutes: 20, pacing: "weekly" as const, weeks: 2, sessions: 2 };
  const outcomes = courseOutcomesFixture;
  const threeLessons = {
    prerequisites: "会用表格",
    stages: [{ title: "基础", goal: "会核对" }],
    lessons: [
      { number: 1, topic: "核对流程", goal: "能列出核对步骤", exercise: "照清单核对一段样例", assessment: "给出结论", minutes: 15, stage: 1, kind: "lesson", requires: [] },
      { number: 2, topic: "口径差异", goal: "能指出口径差异", exercise: "比对两份口径", assessment: "指出差异", minutes: 15, stage: 1, kind: "lesson", requires: [1] },
      { number: 3, topic: "综合复习", goal: "能独立完成核对", exercise: "核对一份周报", assessment: "复盘证据", minutes: 15, stage: 1, kind: "review", requires: [1, 2] },
    ],
  };

  // 无目标草案的旧路径仍按 weeks × sessions 精确等值。
  assert.throws(() => courseDocument(threeLessons, weekly), /Lesson count must match/);
  assert.deepEqual(outcomesLessonBand(weekly), { min: 2, max: 4 });

  const adopted = courseDraftResult(weekly, threeLessons, outcomes);
  assert.equal(adopted.document.lessons.length, 3, "3 节课不再被 2×2 反向钉死为 4 节");
  assert.equal(adopted.document.scoped_out, undefined);

  const narrowed = courseDraftResult(weekly, { ...threeLessons, scoped_out: [outcomes.outcomes[2].statement] }, outcomes);
  assert.deepEqual(narrowed.document.scoped_out, [outcomes.outcomes[2].statement]);
  assert.throws(() => courseDraftResult(weekly, { ...threeLessons, scoped_out: ["凭空编造的目标"] }, outcomes), /scoped_out/);

  const context = courseGenerationContext(weekly, outcomes);
  assert.equal(context.constraints.min_lesson_count, 2);
  assert.equal(context.constraints.max_lesson_count, 4);
  assert.equal(context.schema.properties.lessons.minItems, 2);
  assert.equal(context.schema.properties.lessons.maxItems, 4);

  const legacy = courseGenerationContext(weekly);
  assert.equal(legacy.constraints.lesson_count, 4);
  assert.deepEqual(legacy.constraints.lesson_numbers, [1, 2, 3, 4]);
});

test("the outcomes_draft work round-trips through the runner with the brief as its only input", async () => {
  let seen: any;
  const f = await setup();
  (f.llm as any).complete = async (input: any) => {
    seen = input;
    return { text: JSON.stringify(courseOutcomesFixture), provider: "synthetic", providerModel: "fixture" };
  };
  const created = await f.work.create(owner, { kind: "outcomes_draft", route_id: routeId, base_revision: 1, brief }, "work-outcomes-0001");
  await f.runner.execute(owner, created.id);
  const done = await f.work.read(owner, created.id);
  assert.equal(done.status, "succeeded");
  assert.equal(done.output!.scene_key, "lighttick.course_outcomes.v1");
  assert.equal(done.output!.outcomes.length, 3);
  assert.equal(done.output!.bloom_process, undefined);
  const input = JSON.parse(seen.messages.at(-1).content.split("INPUT_JSON=")[1]);
  assert.equal(input.brief.goal, brief.goal);
  assert.deepEqual(Object.keys(input), ["brief"]);
  // outcomes_draft 的成果落到目标草案，不走 adopt 发布。
  await assert.rejects(
    f.work.adopt(owner, created.id, { base_revision: done.revision, base_route_revision: 1, expected_digest: done.output_digest! }, "work-adopt-0001"),
    (e: any) => /answer its questions/.test(e.message) && e.statusCode === 409,
  );
});

test("the outcomes flow also runs before the course exists on a client-minted route id", async () => {
  const f = await setup();
  const fresh = "plan-" + "9".repeat(8);
  const saved = await f.inbox.saveDraft({ ...owner, userId: "fresh-owner" }, fresh, draftBody(0), "outcomes-save-0001", async () => {});
  assert.equal(saved.status, "draft");
  const answered = await f.inbox.answer({ ...owner, userId: "fresh-owner" }, fresh,
    { n: 1, decision: "adopt" }, "outcomes-answer-001", async () => {});
  assert.equal(answered.status, "draft");
  await assert.rejects(f.inbox.saveDraft({ ...owner, userId: "fresh-owner" }, "not-a-route", draftBody(0), "outcomes-save-0002", async () => {}),
    (e: any) => e.statusCode === 422);
});

test("the outcome output validator rejects out-of-range and mislabeled outcomes", async () => {
  assert.throws(() => courseOutcomesOutput({ ...courseOutcomesFixture, outcomes: [courseOutcomesFixture.outcomes[0]] }), /two to five/);
  assert.throws(
    () => courseOutcomesOutput({
      ...courseOutcomesFixture,
      outcomes: [
        { statement: "会核对", bloom_process: "master", bloom_knowledge: "procedural" },
        { statement: "会复查", bloom_process: "apply", bloom_knowledge: "procedural" },
      ],
    }),
    /bloom_process/,
  );
});

test("F5: saving a goal-first course accepts the outcome band instead of requiring exactly weeks × sessions", async () => {
  const weekly = { title: "核对课", goal: "独立核对周报", level: "Beginner", minutes: 20, pacing: "weekly" as const, weeks: 2, sessions: 2 };
  const doc = (count: number) => ({
    prerequisites: "会用表格",
    stages: [{ title: "基础", goal: "会核对" }],
    lessons: Array.from({ length: count }, (_, i) => ({
      number: i + 1, topic: `第${i + 1}课`, goal: "能完成核对", exercise: "照清单核对样例",
      assessment: "给出结论", minutes: 15, stage: 1, kind: i === count - 1 ? "review" : "lesson",
      requires: i === 0 ? [] : [i],
    })),
  });
  const f = await setup();
  // 没有目标记录时保持 weeks × sessions 精确等值（2×2=4）。
  await assert.rejects(
    f.routes.save(owner, routeId, { base_revision: 1, brief: weekly, document: doc(3) }, "route-save-band-0001"),
    (e: any) => /Lesson count must match/.test(e.message) && e.statusCode === 422,
  );
  // 目标草案未确认（draft）仍不放开。
  await f.inbox.saveDraft(owner, routeId, draftBody(0), "outcomes-save-band-1", async () => {});
  await assert.rejects(
    f.routes.save(owner, routeId, { base_revision: 1, brief: weekly, document: doc(3) }, "route-save-band-0002"),
    (e: any) => /Lesson count must match/.test(e.message) && e.statusCode === 422,
  );
  await f.inbox.answer(owner, routeId, { n: 1, decision: "adopt" }, "outcomes-answer-band-1", async () => {});
  await f.inbox.answer(owner, routeId, { n: 2, decision: "adopt" }, "outcomes-answer-band-2", async () => {});
  await f.inbox.answer(owner, routeId, { n: 3, decision: "adopt" }, "outcomes-answer-band-3", async () => {});
  // 目标确认后 3 课（落在 2..4 带宽内）可以采纳/保存，继续按精确 4 课校验就会 422。
  const saved = await f.routes.save(owner, routeId, { base_revision: 1, brief: weekly, document: doc(3) }, "route-save-band-0003");
  assert.equal(saved.document.lessons.length, 3);
  assert.equal(saved.brief.pacing, "weekly");
  // 超过容量（5 > 4）与少于下限（1 < 2）仍然被拒。
  await assert.rejects(
    f.routes.save(owner, routeId, { base_revision: 2, brief: weekly, document: doc(5) }, "route-save-band-0004"),
    (e: any) => /Lesson count must match/.test(e.message) && e.statusCode === 422,
  );
  await assert.rejects(
    f.routes.save(owner, routeId, { base_revision: 2, brief: weekly, document: doc(1) }, "route-save-band-0005"),
    (e: any) => /Lesson count must match/.test(e.message) && e.statusCode === 422,
  );
});
