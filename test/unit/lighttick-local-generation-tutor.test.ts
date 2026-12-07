import assert from "node:assert/strict";
import test from "node:test";
import { InMemoryJobQueue } from "../../src/infrastructure/queue/bullmq/in-memory-queue.ts";
import { LIGHTTICK_AI_SCENES } from "../../src/modules/lighttick/ai/lighttick-ai-scenes.ts";
import { LearningRouteService } from "../../src/modules/lighttick/learning/learning-route.service.ts";
import { LearningWorkRunner } from "../../src/modules/lighttick/learning/learning-work.runner.ts";
import { LearningWorkService } from "../../src/modules/lighttick/learning/learning-work.service.ts";
import { NativeLearningService } from "../../src/modules/lighttick/learning/native-learning.service.ts";
import { prepareLearningGeneration } from "../../src/modules/lighttick/learning/learning-work-generation.ts";
import { STRUCTURED_THINKING, tutorMaterial } from "../../src/modules/lighttick/learning/tutor-material.ts";
import { TUTOR_SCHEMA, TutorWork } from "../../src/modules/lighttick/learning/tutor-work.ts";
import { LocalGenerationService } from "../../src/modules/lighttick/personal-model/local-generation.service.ts";
import type { LLMCompletionRequest } from "../../src/services/llm-manager-types.ts";
import { InMemoryLightTickRepository } from "../../src/testing/in-memory-lighttick-repository.ts";
import { routeFixture } from "../support/learning-route-fixture.ts";
import { syntheticLearningOutput } from "../support/lesson-draft-fixture.ts";

/**
 * browser 协议 4.3/5.2：课内家教（learning_tutor）走浏览器围栏时，
 * 准备包与后端 prepareLearningGeneration 完全一致，同一原始输出在校验/落库上同结果。
 */
const owner = { appId: "lighttick" as const, userId: "browser-tutor-owner" };
const other = { ...owner, userId: "browser-tutor-other" };
const routeId = "plan-browser-tutor";
const material = tutorMaterial(STRUCTURED_THINKING);
const answer = "已核实 9 条，另有 3 条待补数据。";
const helpReply = { message: "先说结论，再给依据。", next_step: "圈出一个确定的事实。", verdict: "help", answer_quote: "" };
const feedbackReply = { message: "答案区分了已核实和待核实。", next_step: "再加一句建议行动。", verdict: "supported", answer_quote: "已核实 9 条" };

function setup() {
  const now = new Date("2026-11-04T08:00:00Z");
  const repository = new InMemoryLightTickRepository();
  const native = new NativeLearningService(repository, true, () => now);
  const routes = new LearningRouteService(native);
  const work = new LearningWorkService(routes, new InMemoryJobQueue(), () => true);
  const calls: Record<string, any>[] = [];
  let reply: Record<string, any> = helpReply;
  const llm = {
    complete: async (request: LLMCompletionRequest) => {
      const body = JSON.parse(String(request.messages[1]!.content).split("\nINPUT_JSON=")[1]!);
      calls.push(body);
      const output = body.action ? reply : (syntheticLearningOutput(body) ?? routeFixture().document);
      return { provider: "fake", providerModel: "tutor-fixture", modelKey: "tutor-fixture", text: JSON.stringify(output) };
    },
  };
  const runner = new LearningWorkRunner(work, llm, {
    readFile: async () => { throw new Error("fixtures do not read files"); },
    fetchUrl: async () => { throw new Error("fixtures do not fetch"); },
  });
  const service = new LocalGenerationService({
    repository,
    scopePolicy: { assertFull: async () => {} },
    planningEnabled: false,
    learningWork: work,
    resolveAiScene: async scene => LIGHTTICK_AI_SCENES[scene],
  }, async () => {}, () => now);
  return { repository, native, routes, work, runner, calls, service,
    respond: (value: Record<string, any>) => { reply = value; } };
}

type Fixture = ReturnType<typeof setup>;

async function publishFirstLesson(f: Fixture, o = owner, rid = routeId, suffix = "") {
  const proposed = await f.work.create(o, {
    kind: "route_draft", route_id: rid, base_revision: 0,
    brief: routeFixture().brief, tutor_topic: STRUCTURED_THINKING,
  }, "browser-tutor-route" + suffix);
  await f.runner.execute(o, proposed.id);
  const routeDraft = await f.work.read(o, proposed.id);
  assert.equal(routeDraft.status, "succeeded");
  const adopted = await f.work.adopt(o, routeDraft.id, {
    base_revision: routeDraft.revision, base_route_revision: 0, expected_digest: routeDraft.output_digest,
  }, "browser-tutor-adopt-route" + suffix);
  const route = await f.routes.publish(o, rid, { base_revision: adopted.result.revision }, "browser-tutor-publish" + suffix);
  const lessonDraft = await f.work.create(o, {
    kind: "lesson_draft", route_id: rid, base_revision: route.revision, number: 1, tutor_topic: STRUCTURED_THINKING,
  }, "browser-tutor-lesson" + suffix);
  await f.runner.execute(o, lessonDraft.id);
  const draft = await f.work.read(o, lessonDraft.id);
  const lesson = await f.work.adopt(o, draft.id, {
    base_revision: draft.revision, base_route_revision: route.revision, expected_digest: draft.output_digest,
  }, "browser-tutor-adopt-lesson" + suffix);
  const { publication } = await f.native.publication(o, lesson.result.id, lesson.result.content_version);
  await f.native.privateCommand(o, publication.lessonId, {
    content_version: publication.contentVersion, action: "save", base_revision: 0,
    notes: "本机笔记不应外发", answers: [{ id: material.question.id, prompt: material.question.prompt, answer }],
  }, "browser-tutor-answer" + suffix);
  const state = await f.native.privateState(o, publication.lessonId, publication.contentVersion);
  return { lessonId: publication.lessonId, version: publication.contentVersion, answerRevision: state.notesRevision };
}

const turn = (version: string, action: string, extra: Record<string, unknown> = {}) => ({
  content_version: version, action, concept_id: material.concept.id, question_id: material.question.id, consent: true, ...extra,
});
const submitBody = (generation: { revision: number; digest: string }, output: unknown) => ({
  base_revision: generation.revision, digest: generation.digest, output: JSON.stringify(output), finish_reason: "stop",
});

test("BG01 tutor browser package reuses the server tutor builder and schema", async () => {
  const f = setup();
  const { lessonId, version } = await publishFirstLesson(f);
  const generation = await f.service.prepare(owner, "browser-tutor-package", {
    scene: "learning_tutor", input: { lesson_id: lessonId, ...turn(version, "explain") },
  });
  const businessId = (await f.service.status(owner, generation.id)).business_id;
  const row = (await f.work.store.get(owner, businessId))!;
  assert.equal(row.kind, "tutor_turn");
  assert.equal(row.status, "running");
  assert.equal(row.fence, generation.id, "围栏必须绑定本次浏览器尝试");
  const backend = prepareLearningGeneration(row, [], LIGHTTICK_AI_SCENES.learning_tutor);
  assert.deepEqual(generation.messages, backend.request.messages);
  assert.deepEqual(generation.output_schema, TUTOR_SCHEMA);
  assert.equal(generation.model_requirements.max_output_tokens, backend.request.maxTokens);
  // 私人笔记永不进入浏览器包；页面自己拿不到答案以外的上下文。
  assert.ok(!JSON.stringify(generation.messages).includes("本机笔记"));
  assert.equal(row.input.submission, undefined, "explain 不携带已保存答案");
});

test("BG02 the same raw output is accepted or rejected identically through browser and server paths", async () => {
  const f = setup();
  // 两条路径落在两个独立账号/课程上，避免同一回合去重掩盖差异。
  const server = await publishFirstLesson(f, owner, routeId);
  const browser = await publishFirstLesson(f, other, "plan-browser-tutor-2", "-2");
  const serverRequest = turn(server.version, "feedback", { answer_revision: server.answerRevision });
  const browserRequest = turn(browser.version, "feedback", { answer_revision: browser.answerRevision });

  const serverTurn = await new TutorWork(f.work).submit(owner, server.lessonId, serverRequest, "browser-tutor-server", async () => {});
  f.respond(feedbackReply);
  await f.runner.execute(owner, serverTurn.id);
  const serverOutcome = (await f.work.store.get(owner, serverTurn.id))!;

  const generation = await f.service.prepare(other, "browser-tutor-feedback", { scene: "learning_tutor", input: { lesson_id: browser.lessonId, ...browserRequest } });
  const accepted = await f.service.submit(other, generation.id, "browser-tutor-submit", submitBody(generation, feedbackReply));
  assert.equal(accepted.status, "succeeded");
  const browserWork = (await f.work.store.get(other, accepted.business_id))!;

  assert.equal(serverOutcome.status, "succeeded");
  assert.equal(browserWork.status, "succeeded");
  const semantic = (output: Record<string, any>) => ({
    message: output.message, next_step: output.next_step, verdict: output.verdict,
    answer_quote: output.answer_quote, concept_id: output.concept_id, question_id: output.question_id,
  });
  assert.deepEqual(semantic(browserWork.output!), semantic(serverOutcome.output!), "同一原始输出必须得到同一判定与文案");
  assert.equal(browserWork.output?.model, "browser", "浏览器结果标注 browser 来源");
  assert.equal(browserWork.output?.provider, "browser_personal");
  assert.equal(serverOutcome.output?.provider, "fake", "服务端结果保留真实 provider");
  assert.equal(browserWork.output?.answer_quote, feedbackReply.answer_quote);
  assert.equal((await f.native.privateState(other, browser.lessonId, browser.version)).completed, false, "反馈不得宣称掌握");

  // 不存在的引用：两条路径都必须拒绝、不落可用输出。
  const bogus = { ...feedbackReply, answer_quote: "这段引用并不存在于答案" };
  f.respond(bogus);
  // 先改答案：同一答案的反馈会被去重成原回合，无法产生新的模型调用。
  const save = (o: typeof owner, lessonId: string, v: string, base: number, tag: string) => f.native.privateCommand(o, lessonId, {
    content_version: v, action: "save", base_revision: base, notes: "改过的笔记",
    answers: [{ id: material.question.id, prompt: material.question.prompt, answer: answer + " 已补一条。" }],
  }, "browser-tutor-resave" + tag);
  const serverBase = (await f.native.privateState(owner, server.lessonId, server.version)).notesRevision;
  await save(owner, server.lessonId, server.version, serverBase, "-server");
  const otherBase = (await f.native.privateState(other, browser.lessonId, browser.version)).notesRevision;
  await save(other, browser.lessonId, browser.version, otherBase, "-browser");
  const revision = (await f.native.privateState(owner, server.lessonId, server.version)).notesRevision;
  const otherRevision = (await f.native.privateState(other, browser.lessonId, browser.version)).notesRevision;
  const serverBogus = await new TutorWork(f.work).submit(owner, server.lessonId,
    turn(server.version, "feedback", { answer_revision: revision }), "browser-tutor-server-bogus", async () => {});
  await f.runner.execute(owner, serverBogus.id);
  assert.equal((await f.work.store.get(owner, serverBogus.id))!.errorCode, "LEARNING_OUTPUT_INVALID");

  const changedRequest = turn(browser.version, "feedback", { answer_revision: otherRevision });
  const freshBogus = await f.service.prepare(other, "browser-tutor-bogus-2", { scene: "learning_tutor", input: { lesson_id: browser.lessonId, ...changedRequest } });
  await assert.rejects(f.service.submit(other, freshBogus.id, "browser-tutor-bogus-submit", submitBody(freshBogus, bogus)),
    { code: "LIGHTTICK_SCENE_OUTPUT_INVALID", statusCode: 422 });

  // 已完成过的同一反馈不得让页面再调一次模型。
  await assert.rejects(f.service.prepare(other, "browser-tutor-again", { scene: "learning_tutor", input: { lesson_id: browser.lessonId, ...browserRequest } }),
    { statusCode: 409 });
});

test("BG03/BG05 revoked consent, expired fences, replay and cross-owner attempts never materialize", async () => {
  const f = setup();
  const { lessonId, version } = await publishFirstLesson(f);
  const input = { lesson_id: lessonId, ...turn(version, "hint") };

  // 同键同体重放：返回同一尝试，不重复建行。
  const first = await f.service.prepare(owner, "browser-tutor-replay", { scene: "learning_tutor", input });
  const replay = await f.service.prepare(owner, "browser-tutor-replay", { scene: "learning_tutor", input });
  assert.equal(replay.id, first.id);

  // 跨 owner：看不到别人的尝试。
  await assert.rejects(f.service.status(other, first.id), { code: "LIGHTTICK_RESOURCE_NOT_FOUND", statusCode: 404 });

  // 撤权：准备后收回私人学习授权 → 提交被拒，且不产生输出。
  const generation = await f.service.prepare(owner, "browser-tutor-revoke", { scene: "learning_tutor", input });
  const authority = (await f.native.authority(owner))!;
  await f.native.consent(owner, { base_revision: authority.revision, reading_enabled: true, private_enabled: false }, "browser-tutor-consent-off");
  const latest = (await f.native.authority(owner))!;
  await f.native.consent(owner, { base_revision: latest.revision, reading_enabled: true, private_enabled: true }, "browser-tutor-consent-on");
  await assert.rejects(f.service.submit(owner, generation.id, "browser-tutor-revoke-submit", submitBody(generation, helpReply)),
    { code: "LIGHTTICK_GENERATION_CONTEXT_CHANGED", statusCode: 409 });
  assert.equal((await f.work.store.get(owner, (await f.service.status(owner, generation.id)).business_id))!.output, null);

  // 取消后迟到输出不落库。
  const cancellable = await f.service.prepare(owner, "browser-tutor-cancel", { scene: "learning_tutor", input });
  await f.service.cancel(owner, cancellable.id);
  await assert.rejects(f.service.submit(owner, cancellable.id, "browser-tutor-cancel-submit", submitBody(cancellable, helpReply)),
    { code: "LIGHTTICK_GENERATION_CANCELLED", statusCode: 409 });
  assert.equal((await f.work.store.get(owner, (await f.service.status(owner, cancellable.id)).business_id))!.output, null);

  // 浏览器不接受 reference（不调模型，应由页面直接读）。
  await assert.rejects(f.service.prepare(owner, "browser-tutor-reference",
    { scene: "learning_tutor", input: { lesson_id: lessonId, ...turn(version, "reference", { consent: false }) } }),
    { statusCode: 422 });
});