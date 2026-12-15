import test from "node:test";
import assert from "node:assert/strict";
import { InMemoryLightTickRepository } from "../../src/testing/in-memory-lighttick-repository.ts";
import { InMemoryJobQueue } from "../../src/infrastructure/queue/bullmq/in-memory-queue.ts";
import { NativeLearningService } from "../../src/modules/lighttick/learning/native-learning.service.ts";
import { LearningRouteService } from "../../src/modules/lighttick/learning/learning-route.service.ts";
import { LearningWorkService } from "../../src/modules/lighttick/learning/learning-work.service.ts";
import { WorkReportPracticeService, REPORT_RUBRIC } from "../../src/modules/lighttick/learning/work-report-practice.ts";
import { finalizeLearningWork } from "../../src/modules/lighttick/learning/learning-work-finalize.ts";
import { teachingPadding } from "../support/lesson-draft-fixture.ts";
import {
  conceptId,
  conceptMasteryLabel,
  initialConceptState,
  nextConceptState,
  objectiveId,
  REVIEW_INTERVALS,
  type ConceptStateRecord,
} from "../../src/modules/lighttick/learning/concept-ledger.types.ts";
import {
  captureLessonLedger,
  quotesReferenceAnalysis,
  recordConceptResult,
  recordConceptSubmission,
  reviewBacklog,
  routeMasteryLabels,
} from "../../src/modules/lighttick/learning/concept-ledger.ts";

/**
 * AINovel 借鉴批次 4（概念账本 + 复习调度，v2 §4.2/§8）：
 * - 概念 id = digest(route_id, primary_concept) 稳定；课节改标题即新概念，旧状态保留。
 * - 状态机规则写死：练过／独立通过／待复习 三态，固定阶梯 1→3→7→16→35 天；
 *   用过辅助或证据不可得最高只到「练过」。
 * - needs_review 不撤销已确认的「学完」事实。
 */

const owner = { appId: "lighttick" as const, userId: "ledger-owner" };
const routeId = "ledger-course";
const state = (over: Partial<ConceptStateRecord> = {}): ConceptStateRecord =>
  ({ ...initialConceptState(routeId, "con-" + "0".repeat(40), "2026-12-15T00:00:00.000Z"), ...over });

test("stable concept ids freeze per title and a retitled lesson becomes a new concept", () => {
  const first = conceptId(routeId, "目标拆解");
  assert.equal(first, conceptId(routeId, "  目标拆解 "));
  assert.equal(first, conceptId(routeId, "目标拆解"));
  assert.notEqual(first, conceptId(routeId, "目标进阶"));
  assert.notEqual(first, conceptId("ledger-other", "目标拆解"));
  assert.match(first, /^con-[a-f0-9]{40}$/);
  assert.match(objectiveId(routeId, 1), /^obj-[a-f0-9]{40}$/);
});

test("the mastery ladder runs 1→3→7→16→35 days and caps on the last rung", () => {
  let current = state({ level: "practiced" });
  const expected = [1, 3, 7, 16, 35, 35];
  for (const days of expected) {
    current = nextConceptState(current, {
      kind: "result", at: "2026-12-15T10:00:00.000Z", date: "2026-12-15",
      result: "meets_standard", assisted: false,
    });
    assert.equal(
      (Date.parse(current.nextReviewAt!) - Date.parse("2026-12-15")) / 86_400_000,
      days,
    );
    assert.equal(current.level, "independent");
    assert.equal(current.independence, "independent");
  }
  assert.equal(current.intervalStep, REVIEW_INTERVALS.length - 1);
});

test("assisted or unverified passes never promote beyond practiced; wrong answers drop into needs_review", () => {
  const practiced = nextConceptState(state(), { kind: "submitted", at: "2026-12-15T10:00:00.000Z" });
  assert.equal(practiced.level, "practiced");
  assert.equal(practiced.exposureCount, 1);

  const assisted = nextConceptState(practiced, {
    kind: "result", at: "2026-12-15T11:00:00.000Z", date: "2026-12-15", result: "meets_standard", assisted: true,
  });
  assert.equal(assisted.level, "practiced", "看过参考分析/用过提示最高只到 practiced");
  assert.equal(assisted.independence, "assisted");

  const unverified = nextConceptState(practiced, {
    kind: "result", at: "2026-12-15T11:00:00.000Z", date: "2026-12-15", result: "meets_standard", assisted: null,
  });
  assert.equal(unverified.level, "practiced", "证据不可得留档 unverified，不升 independent");
  assert.equal(unverified.independence, "unverified");

  const failed = nextConceptState({ ...state(), level: "independent", intervalStep: 2, nextReviewAt: "2026-12-22" }, {
    kind: "result", at: "2026-12-15T11:00:00.000Z", date: "2026-12-15", result: "needs_revision", assisted: false,
  });
  assert.equal(failed.level, "needs_review", "再测失败置 needs_review");
  assert.equal(failed.intervalStep, 1, "答错退一档");
  assert.equal(failed.nextReviewAt, "2026-12-18");

  const inconclusive = nextConceptState({ ...state(), level: "practiced", intervalStep: 2 }, {
    kind: "result", at: "2026-12-15T11:00:00.000Z", date: "2026-12-15", result: "insufficient_evidence", assisted: false,
  });
  assert.equal(inconclusive.level, "practiced", "证据不足不判错");
  assert.equal(inconclusive.intervalStep, 2, "证据不足不进不退");
});

test("mastery labels show only practiced / independent / needs_review, and overdue means needs_review", () => {
  assert.equal(conceptMasteryLabel(undefined, "2026-12-15"), undefined);
  assert.equal(conceptMasteryLabel(state(), "2026-12-15"), undefined, "未练课次不出标签");
  assert.equal(conceptMasteryLabel(state({ level: "practiced", nextReviewAt: "2026-12-20" }), "2026-12-15"), "practiced");
  assert.equal(conceptMasteryLabel(state({ level: "independent", nextReviewAt: "2026-12-20" }), "2026-12-15"), "independent");
  assert.equal(conceptMasteryLabel(state({ level: "needs_review" }), "2026-12-15"), "needs_review");
  assert.equal(conceptMasteryLabel(state({ level: "independent", nextReviewAt: "2026-12-10" }), "2026-12-15"), "needs_review",
    "到期未复习即待复习");
});

test("reference-analysis copies count as assistance, ordinary writing does not", () => {
  const body = [
    "## 引导问题\n为什么先说结论？",
    "## 练习\n写一句进度说明。",
    "## 参考分析",
    "进度说明要先给结论，再列事实与风险，最后给出下一步安排，让读者在三十秒内抓住重点。",
    "## 自查\n是否有结论？",
  ].join("\n\n");
  assert.equal(quotesReferenceAnalysis("进度说明要先给结论，再列事实与风险，最后给出下一步安排，让读者在三十秒内抓住重点。", body), true);
  assert.equal(quotesReferenceAnalysis("本周接口联调完成，压测结论待核实，下一步补齐数据。", body), false);
  assert.equal(quotesReferenceAnalysis("进度说明要先给结论", body), false, "短引用不算抄");
  assert.equal(quotesReferenceAnalysis("任意内容", "没有参考分析章节的正文"), false);
});

const blueprint = { number: 1, topic: "目标拆解", goal: "把目标拆成可核对的结果", minutes: 15, kind: "lesson" as const };
const lessonContent = [
  "## 引导问题\n为什么目标要拆成结果？",
  "## 回忆检查\n1. 什么算可核对的结果？",
  "## 概念\n目标要落到可核对的结果上。",
  "## 示范\n把一句愿景拆成三条结果。",
  "## 边界\n不写无法核对的形容词。",
  "## 练习\n把一个目标拆成三条结果。完成标准：三条结果都可核对。",
  "## 迁移任务\n换个目标再拆一次。",
  `## 展开\n${teachingPadding(520)}`,
  "---",
  "## 参考分析\n结果要可核对，先看对象与口径。",
  "## 自查\n每条结果能核对吗？",
  "## 记忆提示\n目标看结果，结果看口径。",
].join("\n\n");
const lessonDesign = {
  primary_concept: "目标拆解",
  objective: "把一个目标拆成三条可核对的结果",
  concepts_used: ["目标拆解"],
  estimated_read_minutes: 1,
  estimated_practice_minutes: 14,
  exercise_rubric: [
    { title: "结果可核对", standard: "每条结果都有对象与口径。" },
    { title: "数量完整", standard: "恰好三条结果。" },
  ],
  covers: [],
};

async function setup() {
  const repo = new InMemoryLightTickRepository(), queue = new InMemoryJobQueue();
  const native = new NativeLearningService(repo, true);
  const work = new LearningWorkService(new LearningRouteService(native), queue);
  await native.saveCollection(owner, routeId, { base_revision: 0, title: "目标拆解课", archived: false }, "collection-ledger");
  const lesson = await native.publish(
    owner,
    "lesson-ledger-1",
    {
      base_revision: 0, collection_id: routeId, number: 1, title: "目标拆解",
      content: lessonContent, references: "", source_url: "", design: lessonDesign,
    },
    "publish-ledger-1",
    undefined,
    { routeId, number: 1, blueprint },
  );
  return { repo, native, work, lesson, service: new WorkReportPracticeService(work) };
}

test("publishing a designed lesson freezes its concept and four lesson items, idempotently", async () => {
  const f = await setup();
  const concepts = await f.repo.getCourseConcepts(owner, routeId);
  assert.equal(concepts.length, 1);
  assert.equal(concepts[0]!.conceptId, conceptId(routeId, "目标拆解"));
  assert.equal(concepts[0]!.name, "目标拆解");
  assert.equal(concepts[0]!.definition, lessonDesign.objective);
  assert.equal(concepts[0]!.firstLesson, 1);
  assert.deepEqual(concepts[0]!.objectiveIds, [objectiveId(routeId, 1)]);

  const items = await f.repo.listLessonItems(owner, f.lesson.id, f.lesson.content_version);
  assert.deepEqual(items.map(item => item.kind).sort(), ["check", "demo", "practice", "read"]);
  assert.equal(items.every(item => item.objectiveId === objectiveId(routeId, 1)), true);

  await captureLessonLedger(f.repo, owner, {
    routeId, routeVersion: 1, lessonId: f.lesson.id, lessonNumber: 1,
    contentVersion: f.lesson.content_version, design: lessonDesign, createdAt: "2026-12-15T00:00:00.000Z",
  });
  assert.equal((await f.repo.getCourseConcepts(owner, routeId)).length, 1, "概念行不可变，重复发布不新增");
  assert.equal((await f.repo.listLessonItems(owner, f.lesson.id, f.lesson.content_version)).length, 4);
});

test("a settled practice drives the state machine and review queue without touching the completion fact", async () => {
  const f = await setup();
  // 先确认「学完」事实。
  await f.native.privateCommand(
    owner, f.lesson.id,
    { action: "complete", content_version: f.lesson.content_version, base_revision: 0 },
    "ledger-complete-1", undefined, false, undefined,
  );
  assert.equal((await f.repo.getNativePrivateState(owner, f.lesson.id, f.lesson.content_version))?.completed, true);

  const submission = "把「提升客户满意度」拆成三条结果，分别核对回访率、投诉率与响应时长。";
  const row = await f.service.submit(
    owner, f.lesson.id,
    { content_version: f.lesson.content_version, submission, parent_id: null, consent: true },
    "ledger-submit-1", async () => {},
  );
  const conceptKey = conceptId(routeId, "目标拆解");
  const afterSubmit = await f.repo.getConceptState(owner, routeId, conceptKey);
  assert.equal(afterSubmit?.level, "practiced", "提交练习即练过");
  assert.equal(afterSubmit?.exposureCount, 1);

  // 模拟模型判定回执：独立完成且达标 → independent，下一档 1 天。
  const running = {
    ...(await f.work.store.get(owner, row.id))!,
    status: "running" as const,
    fence: "fence-ledger",
    leaseUntil: new Date(Date.now() + 600_000).toISOString(),
  };
  await f.work.store.save(running, 1);
  await finalizeLearningWork(
    f.work,
    running,
    {
      rubric_id: REPORT_RUBRIC.id,
      verdict: "meets_standard",
      checks: REPORT_RUBRIC.criteria.map(c => ({ criterion_id: c.id, status: "met", quote: submission, explanation: "已核对", suggestion: "" })),
    },
    null,
    async () => {},
  );
  const passed = await f.repo.getConceptState(owner, routeId, conceptKey);
  assert.equal(passed?.level, "independent", "无辅助且达标升独立通过");
  assert.equal(passed?.intervalStep, 1);
  const queue = await f.repo.listReviewQueue(owner, routeId);
  assert.equal(queue.length, 1);
  assert.equal(queue[0]!.conceptId, conceptKey);
  assert.equal(queue[0]!.reason, "scheduled");

  // 再测失败 → needs_review + 退一档；但「学完」事实不动。
  await recordConceptResult(f.repo, owner, {
    routeId, lessonNumber: 1, contentVersion: f.lesson.content_version, design: lessonDesign,
    result: "needs_revision", assisted: false,
    at: "2026-12-16T10:00:00.000Z", date: "2026-12-16",
  });
  const failed = await f.repo.getConceptState(owner, routeId, conceptKey);
  assert.equal(failed?.level, "needs_review");
  assert.equal(failed?.intervalStep, 0, "答错退一档（下限 0）");
  assert.equal((await f.repo.listReviewQueue(owner, routeId))[0]!.reason, "retest_failed");
  assert.equal((await f.repo.getNativePrivateState(owner, f.lesson.id, f.lesson.content_version))?.completed, true,
    "needs_review 不撤销已确认的学完");

  const labels = await routeMasteryLabels(f.repo, owner, routeId, "2026-12-16");
  assert.equal(labels.get(1), "needs_review");
});

test("a revision after feedback or a reference copy is assisted and never reaches independent", async () => {
  const f = await setup();
  const draft = await f.service.submit(
    owner, f.lesson.id,
    { content_version: f.lesson.content_version, submission: "第一版答案", parent_id: null, consent: true },
    "ledger-submit-draft", async () => {},
  );
  const revised = await f.service.submit(
    owner, f.lesson.id,
    {
      content_version: f.lesson.content_version,
      submission: "结果要可核对，先看对象与口径。",  // 成段抄「参考分析」
      parent_id: draft.id, consent: true,
    },
    "ledger-submit-revised", async () => {},
  );
  const work = (await f.work.store.get(owner, revised.id))!;
  assert.equal(work.input.assisted, true, "订正后再交或成段抄参考分析都判 assisted");
  const fresh = await f.service.submit(
    owner, f.lesson.id,
    { content_version: f.lesson.content_version, submission: "我自己的三条结果是甲乙丙。", parent_id: null, consent: true },
    "ledger-submit-fresh", async () => {},
  );
  assert.equal((await f.work.store.get(owner, fresh.id))!.input.assisted, false, "无辅助迹象判独立");
});

test("review backlog counts due concepts that are neither scheduled nor already arranged", async () => {
  const f = await setup();
  await recordConceptSubmission(f.repo, owner, {
    routeId, lessonNumber: 1, contentVersion: f.lesson.content_version, design: lessonDesign, at: "2026-12-15T00:00:00.000Z",
  });
  await recordConceptResult(f.repo, owner, {
    routeId, lessonNumber: 1, contentVersion: f.lesson.content_version, design: lessonDesign,
    result: "meets_standard", assisted: false, at: "2026-12-15T10:00:00.000Z", date: "2026-12-15",
  });
  const key = conceptId(routeId, "目标拆解");
  assert.equal(await reviewBacklog(f.repo, owner, routeId, "2026-12-31", [], []), 1, "到期且未安排 → 计入积压");
  assert.equal(await reviewBacklog(f.repo, owner, routeId, "2026-12-31", [key], []), 0, "已排进本次窗口不计积压");
  assert.equal(await reviewBacklog(f.repo, owner, routeId, "2026-12-31", [], [key]), 0, "已有在途复习安排不计积压");
  assert.equal(await reviewBacklog(f.repo, owner, routeId, "2026-12-15", [], []), 0, "未到期不计积压");
});
