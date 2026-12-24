import assert from "node:assert/strict";
import test from "node:test";
import { InMemoryJobQueue } from "../../src/infrastructure/queue/bullmq/in-memory-queue.ts";
import { LearningRouteService } from "../../src/modules/lighttick/learning/learning-route.service.ts";
import { LearningWorkRunner } from "../../src/modules/lighttick/learning/learning-work.runner.ts";
import { LearningWorkService } from "../../src/modules/lighttick/learning/learning-work.service.ts";
import { NativeLearningService } from "../../src/modules/lighttick/learning/native-learning.service.ts";
import { publishedTutorMaterial, publishedTutorPublication } from "../../src/modules/lighttick/learning/tutor-material.ts";
import { TutorWork } from "../../src/modules/lighttick/learning/tutor-work.ts";
import { learningQuestions } from "../../src/modules/lighttick/learning/learning-questions.ts";
import { LIGHTTICK_SCENE_PROMPTS } from "../../src/modules/lighttick/ai/lighttick-ai-prompts.ts";
import type { LLMCompletionRequest } from "../../src/services/llm-manager-types.ts";
import { InMemoryLightTickRepository } from "../../src/testing/in-memory-lighttick-repository.ts";
import { routeFixture } from "../support/learning-route-fixture.ts";
import { syntheticLearningOutput } from "../support/lesson-draft-fixture.ts";

const owner = { appId: "lighttick" as const, userId: "published-tutor-owner" };
const routeId = "plan-published-tutor";
const helpResponse = { message: "先说说你已经试过哪一步？", next_step: "写下你试过的做法和卡住的位置。", verdict: "help", answer_quote: "" };
const authorize = async () => {};

test("published tutor prompt requires one question, a next step and an explicit compaction note", () => {
  const prompt = LIGHTTICK_SCENE_PROMPTS.learning_tutor;
  assert.match(prompt, /ask what they have already tried/i);
  assert.match(prompt, /at most one question at a time/i);
  assert.match(prompt, /end the reply \(and next_step\) with one concrete executable next step or one guiding question/i);
  assert.match(prompt, /context_note says conversation history was compacted/i);
});

test("ordinary published lessons derive tutor material from frozen design and reviewed sources", async () => {
  let now = new Date("2026-12-16T08:00:00Z");
  const repository = new InMemoryLightTickRepository();
  const native = new NativeLearningService(repository, true, () => now);
  const routes = new LearningRouteService(native);
  const work = new LearningWorkService(routes, new InMemoryJobQueue(), () => true);
  const tutor = new TutorWork(work);
  const calls: Record<string, any>[] = [];
  const llm = { complete: async (request: LLMCompletionRequest) => {
    const body = JSON.parse(String(request.messages[1]!.content).split("\nINPUT_JSON=")[1]!);
    calls.push(body);
    const output = body.action ? helpResponse : syntheticLearningOutput(body) ?? routeFixture().document;
    return { provider: "fake", providerModel: "fixture", modelKey: "fixture", text: JSON.stringify(output) };
  } };
  const runner = new LearningWorkRunner(work, llm, {
    readFile: async () => { throw new Error("no files"); }, fetchUrl: async () => { throw new Error("no fetch"); },
  });
  const proposed = await work.create(owner, { kind: "route_draft", route_id: routeId, base_revision: 0, brief: routeFixture().brief }, "pub-route");
  await runner.execute(owner, proposed.id);
  const draft = await work.read(owner, proposed.id);
  const adopted = await work.adopt(owner, draft.id, { base_revision: draft.revision, base_route_revision: 0, expected_digest: draft.output_digest }, "pub-adopt");
  const route = await routes.publish(owner, routeId, { base_revision: adopted.result.revision }, "pub-publish");
  const lessonDraft = await work.create(owner, { kind: "lesson_draft", route_id: routeId, base_revision: route.revision, number: 1 }, "pub-lesson");
  await runner.execute(owner, lessonDraft.id);
  const ready = await work.read(owner, lessonDraft.id);
  assert.equal(ready.status, "succeeded", JSON.stringify(ready));
  const adoptedLesson = await work.adopt(owner, ready.id, { base_revision: ready.revision, base_route_revision: route.revision, expected_digest: ready.output_digest }, "pub-adopt-lesson");
  const { lesson, publication } = await native.publication(owner, adoptedLesson.result.id, adoptedLesson.result.content_version);
  assert.equal(publication.tutorTopic ?? null, null, "ordinary lesson has no built-in tutor topic");
  const design = (await repository.getLessonDesign(owner, lesson.id, publication.contentVersion))!.design;
  const material = publishedTutorMaterial(publication, design, lesson.collectionId);
  const expectedQuestion = learningQuestions(publication.content)[0]!;
  assert.equal(material.question.id, expectedQuestion.id);
  assert.equal(material.question.prompt, expectedQuestion.prompt);
  assert.equal(material.concept.title, "First");
  assert.match(material.question.standard, /至少一条事实能追到来源/);
  assert.match(material.source.text, /明确上传的合成资料/);
  assert.match(material.excerpt, /结论要建立在可核对的事实上/);
  assert.match(material.excerpt, /第一步列出已核实事项/);
  const payload = publishedTutorPublication(publication, design, lesson.collectionId);
  assert.equal(payload.topic, material.topic);
  assert.equal(payload.source_title, material.source.title);
  assert.match(payload.body, /## 概念/);
  assert.match(payload.reference_analysis, /只有已核对的事项可以作为确定依据/);
  const answer = "已核实一条事实，另一条待核实。";
  await native.privateCommand(owner, lesson.id, {
    content_version: publication.contentVersion, action: "save", base_revision: 0, notes: "只限本课",
    answers: [{ id: material.question.id, prompt: material.question.prompt, answer }],
  }, "pub-answer");
  const command = (action: string, extra: Record<string, unknown> = {}) => ({
    content_version: publication.contentVersion, action, concept_id: material.concept.id, question_id: material.question.id, consent: true, ...extra,
  });
  const first = await tutor.submit(owner, lesson.id, command("explain"), "pub-explain", authorize);
  await runner.execute(owner, first.id);
  const firstTurn = calls.at(-1)!;
  assert.equal(firstTurn.action, "explain");
  assert.equal(firstTurn.material.source, material.source.text);
  assert.match(firstTurn.material.excerpt, /第一步列出已核实事项/);
  assert.equal(firstTurn.context_note, undefined, "first turn has no compaction note");
  const second = await tutor.submit(owner, lesson.id, command("hint"), "pub-hint", authorize);
  await runner.execute(owner, second.id);
  assert.match(String(calls.at(-1)!.context_note), /history was compacted/i, "later turns explicitly disclose omitted history");
  assert.equal((await work.read(owner, second.id)).output?.message, helpResponse.message);
});
