import assert from "node:assert/strict";
import test from "node:test";
import { Ajv2020 } from "ajv/dist/2020.js";
import { LightTickLocalGenerationStatusSchema } from "../../src/generated/openapi/public-contracts.generated.ts";
import { InMemoryJobQueue } from "../../src/infrastructure/queue/bullmq/in-memory-queue.ts";
import { LIGHTTICK_AI_SCENES } from "../../src/modules/lighttick/ai/lighttick-ai-scenes.ts";
import { LearningRouteService } from "../../src/modules/lighttick/learning/learning-route.service.ts";
import { LearningWorkRunner } from "../../src/modules/lighttick/learning/learning-work.runner.ts";
import { LearningWorkService } from "../../src/modules/lighttick/learning/learning-work.service.ts";
import { NativeLearningService } from "../../src/modules/lighttick/learning/native-learning.service.ts";
import { STRUCTURED_THINKING } from "../../src/modules/lighttick/learning/tutor-material.ts";
import { LocalGenerationService } from "../../src/modules/lighttick/personal-model/local-generation.service.ts";
import type { LLMCompletionRequest } from "../../src/services/llm-manager-types.ts";
import { InMemoryLightTickRepository } from "../../src/testing/in-memory-lighttick-repository.ts";
import { routeFixture } from "../support/learning-route-fixture.ts";
import { syntheticLearningOutput } from "../support/lesson-draft-fixture.ts";

/**
 * 浏览器修复回合：课节代码门的可修复问题（工作量不足、答案不唯一等）在服务端 runner 里
 * 会追加 repairNotes 再生成一次；浏览器只有一跳模型调用，所以由 submit 把这一跳换成
 * 带修复提示的第二版包（status=prepared + repair_round），页面再调一次模型后重新提交。
 * 这里锁住三件事：只换包不落 rejected、只补写一次、补写后同一 work 能正常收口。
 */
const owner = { appId: "lighttick" as const, userId: "browser-lesson-repair-owner" };
const routeId = "plan-browser-lesson-repair";

function setup() {
  const now = new Date("2026-11-04T08:00:00Z");
  const repository = new InMemoryLightTickRepository();
  const native = new NativeLearningService(repository, true, () => now);
  const routes = new LearningRouteService(native);
  const work = new LearningWorkService(routes, new InMemoryJobQueue(), () => true);
  const llm = {
    complete: async (request: LLMCompletionRequest) => {
      const prompt = String(request.messages[1]!.content);
      const body = JSON.parse(prompt.split("\nINPUT_JSON=")[1]!);
      const output = syntheticLearningOutput(body) ?? routeFixture().document;
      return { provider: "fake", providerModel: "lesson-fixture", modelKey: "lesson-fixture", text: JSON.stringify(output) };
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
  return { repository, native, routes, work, runner, service };
}

type Fixture = ReturnType<typeof setup>;

/** 路线 + 第 1 课走服务端；浏览器跳只生成第 2 课，避免撞已发布课节。 */
async function publishFirstLesson(f: Fixture) {
  const proposed = await f.work.create(owner, {
    kind: "route_draft", route_id: routeId, base_revision: 0,
    brief: routeFixture().brief, tutor_topic: STRUCTURED_THINKING,
  }, "browser-lesson-repair-route");
  await f.runner.execute(owner, proposed.id);
  const routeDraft = await f.work.read(owner, proposed.id);
  assert.equal(routeDraft.status, "succeeded");
  const adopted = await f.work.adopt(owner, routeDraft.id, {
    base_revision: routeDraft.revision, base_route_revision: 0, expected_digest: routeDraft.output_digest,
  }, "browser-lesson-repair-adopt-route");
  const route = await f.routes.publish(owner, routeId, { base_revision: adopted.result.revision }, "browser-lesson-repair-publish");
  const lessonDraft = await f.work.create(owner, {
    kind: "lesson_draft", route_id: routeId, base_revision: route.revision, number: 1, tutor_topic: STRUCTURED_THINKING,
  }, "browser-lesson-repair-lesson");
  await f.runner.execute(owner, lessonDraft.id);
  const draft = await f.work.read(owner, lessonDraft.id);
  assert.equal(draft.status, "succeeded");
  await f.work.adopt(owner, draft.id, {
    base_revision: draft.revision, base_route_revision: route.revision, expected_digest: draft.output_digest,
  }, "browser-lesson-repair-adopt-lesson");
  return { routeRevision: route.revision };
}

/** 从准备包的系统/用户消息里取 INPUT_JSON，用合成模型产出合法课节。 */
function syntheticFromPackage(messages: { role: string; content: string }[]) {
  const prompt = messages.map(message => message.content).join("\n");
  const body = JSON.parse(prompt.split("INPUT_JSON=").at(-1)!);
  const output = syntheticLearningOutput(body);
  assert.ok(output, "合成模型必须能给这版蓝图产出课节");
  return output as Record<string, any>;
}

test("repairable lesson gate failure turns the attempt into a second package instead of rejecting", async () => {
  const f = setup();
  await publishFirstLesson(f);
  const revision = (await f.repository.learningRoutes.getLearningRoute(owner, routeId))!.revision;
  const intent = { scene: "learning_lesson" as const, input: { route_id: routeId, base_revision: revision, number: 2 } };
  const generation = await f.service.prepare(owner, "browser-lesson-repair", intent);
  const valid = syntheticFromPackage(generation.messages);
  // 参考分析里同时给两个可能答案：这是确定性可修复门（C3 答案不唯一），不是 fatal。
  const ambiguous = { ...valid, content: valid.content.replace("## 参考分析\n", "## 参考分析\n这句可能有争议，也可能第一句也算对。\n") };
  const repaired = await f.service.submit(owner, generation.id, "browser-lesson-short", {
    base_revision: generation.revision, digest: generation.digest, output: JSON.stringify(ambiguous), finish_reason: "stop",
  }) as Record<string, any>;
  assert.equal(repaired.status, "prepared", "可修复失败不得落 rejected");
  assert.equal(repaired.repair_round, 1);
  assert.equal(repaired.error_code, null);

  // 同一幂等键重新取包：拿到 revision 2，并且消息里带上修复提示与上一稿正文。
  const second = await f.service.prepare(owner, "browser-lesson-repair", intent);
  assert.equal(second.revision, 2);
  assert.notEqual(second.digest, generation.digest);
  const prompt = second.messages.map(message => message.content).join("\n");
  assert.match(prompt, /开放|decisive|争议|选择/i, "第二版必须把修复目标写进提示词");
  assert.ok(second.messages.length >= generation.messages.length);

  // 补写后的合法稿走同一 work 收口，不需要新建工作。
  const fixed = syntheticFromPackage(second.messages);
  const fixedResult = { base_revision: second.revision, digest: second.digest, output: JSON.stringify(fixed), finish_reason: "stop" };
  const accepted = await f.service.submit(owner, generation.id, "browser-lesson-fixed", fixedResult);
  assert.deepEqual(await f.service.submit(owner, generation.id, "browser-lesson-fixed", fixedResult), accepted);
  await assert.rejects(f.service.submit(owner, generation.id, "browser-lesson-fixed", {
    ...fixedResult, output: `${fixedResult.output} `,
  }), { code: "LIGHTTICK_GENERATION_IDEMPOTENCY_MISMATCH" });
  assert.equal(accepted.status, "succeeded");
  assert.equal(accepted.error_code, null);
  const row = (await f.work.store.get(owner, accepted.business_id))!;
  assert.equal(row.status, "succeeded");
  assert.equal(row.kind, "lesson_draft");
  assert.equal(row.repairNotes?.length, 1, "修复目标随工作留档");
});

test("lesson repair stops after the same three-hop budget as the server runner", async () => {
  const f = setup();
  await publishFirstLesson(f);
  const revision = (await f.repository.learningRoutes.getLearningRoute(owner, routeId))!.revision;
  const intent = { scene: "learning_lesson" as const, input: { route_id: routeId, base_revision: revision, number: 2 } };
  let generation = await f.service.prepare(owner, "browser-lesson-repair-once", intent);
  const address = (output: Record<string, any>) => ({
    base_revision: generation.revision, digest: generation.digest, output: JSON.stringify(output), finish_reason: "stop",
  });
  const ambiguousOf = (messages: { role: string; content: string }[]) => {
    const valid = syntheticFromPackage(messages);
    return { ...valid, content: valid.content.replace("## 参考分析\n", "## 参考分析\n这句可能有争议，也可能第一句也算对。\n") };
  };
  const first = await f.service.submit(owner, generation.id, "browser-lesson-hop-1", address(ambiguousOf(generation.messages))) as Record<string, any>;
  assert.equal(first.repair_round, 1);
  generation = await f.service.prepare(owner, "browser-lesson-repair-once", intent);
  const second = await f.service.submit(owner, generation.id, "browser-lesson-hop-2", address(ambiguousOf(generation.messages))) as Record<string, any>;
  assert.equal(second.repair_round, 2, "第二跳仍应给出补写包");
  generation = await f.service.prepare(owner, "browser-lesson-repair-once", intent);
  const third = await f.service.submit(owner, generation.id, "browser-lesson-hop-3", address(ambiguousOf(generation.messages))) as Record<string, any>;
  assert.equal(third.repair_round, 3, "第三跳仍应给出补写包，与服务端三跳预算对齐");
  const matchesContract = new Ajv2020({ strict: false, validateFormats: false }).compile(LightTickLocalGenerationStatusSchema);
  assert.ok(matchesContract(second), JSON.stringify(matchesContract.errors));
  assert.ok(matchesContract(third), JSON.stringify(matchesContract.errors));
  generation = await f.service.prepare(owner, "browser-lesson-repair-once", intent);
  // 第四跳再失败就必须收口成 rejected，不能无限续。
  await assert.rejects(
    f.service.submit(owner, generation.id, "browser-lesson-hop-4", address(ambiguousOf(generation.messages))),
  );
  const status = await f.service.status(owner, generation.id) as Record<string, any>;
  assert.equal(status.status, "rejected");
  const row = (await f.work.store.get(owner, status.business_id))!;
  assert.equal(row.repairNotes?.length, 3, "三跳修复目标都要留档");
  assert.notEqual(row.status, "running", "工作必须收口，不能留在 running");
});
