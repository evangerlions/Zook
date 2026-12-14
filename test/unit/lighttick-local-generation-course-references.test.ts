import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import test from "node:test";
import { InMemoryJobQueue } from "../../src/infrastructure/queue/bullmq/in-memory-queue.ts";
import { LIGHTTICK_AI_SCENES } from "../../src/modules/lighttick/ai/lighttick-ai-scenes.ts";
import { CourseReferenceSearch } from "../../src/modules/lighttick/learning/course-reference-search.ts";
import { LearningRouteService } from "../../src/modules/lighttick/learning/learning-route.service.ts";
import { LearningWorkService } from "../../src/modules/lighttick/learning/learning-work.service.ts";
import { NativeLearningService } from "../../src/modules/lighttick/learning/native-learning.service.ts";
import type { LightTickOwner } from "../../src/modules/lighttick/lighttick.types.ts";
import { LocalGenerationService } from "../../src/modules/lighttick/personal-model/local-generation.service.ts";
import { defaultReadingDiscoveryConfig, ReadingSearchClient } from "../../src/modules/lighttick/reading/reading-discovery.service.ts";
import { InMemoryLightTickRepository } from "../../src/testing/in-memory-lighttick-repository.ts";
import { routeFixture } from "../support/learning-route-fixture.ts";

test("browser route generation freezes public course search outside the owner transaction", async () => {
  const owner = { appId: "lighttick", userId: "browser-course-source-owner" } as const;
  const transactionOwner = new AsyncLocalStorage<LightTickOwner>();
  const repository = new class extends InMemoryLightTickRepository {
    override transaction<T>(owner: LightTickOwner, operation: () => Promise<T>): Promise<T> {
      return super.transaction(owner, () => transactionOwner.run(owner, operation));
    }
  }();
  const clock = () => new Date("2026-12-12T01:00:00Z");
  const native = new NativeLearningService(repository, true, clock);
  const routes = new LearningRouteService(native);
  const config = { ...defaultReadingDiscoveryConfig, enabled: true };
  const first = { title: "Statistics Course", url: "https://college.edu/courses/statistics",
    snippet: "The syllabus introduces sampling and distributions." };
  const second = { title: "Introductory Statistics Syllabus", url: "https://academy.org/courses/statistics",
    snippet: "The course outline includes confidence intervals and assignments." };
  const searchCalls: { body: unknown; owner: LightTickOwner | undefined }[] = [];
  const search = new CourseReferenceSearch(async () => ({ config, key: "fixture-key" }),
    baseUrl => new ReadingSearchClient(baseUrl, async (_url, request) => {
      searchCalls.push({ body: JSON.parse(String(request?.body)), owner: transactionOwner.getStore() });
      return Response.json({ results: [first, second] });
    }));
  const work = new LearningWorkService(routes, new InMemoryJobQueue(), () => true, undefined, search);
  const service = new LocalGenerationService({
    repository,
    scopePolicy: { assertFull: async () => {} },
    planningEnabled: false,
    learningWork: work,
    resolveAiScene: async scene => LIGHTTICK_AI_SCENES[scene],
  }, async () => {}, clock);

  const fixture = routeFixture();
  const brief = { ...fixture.brief, title: "Introductory Statistics",
    goal: "Interpret confidence intervals for a private project", level: "Can chart internal survey data" };
  const intent = { scene: "learning_route", input: { route_id: "plan-browser-course-references", base_revision: 0, brief } };
  const prepareKey = "browser-course-references-prepare";
  await assert.rejects(service.prepare(owner, "invalid-browser-course-references", {
    ...intent, input: { ...intent.input, unexpected: true },
  }), { statusCode: 422 });
  assert.deepEqual(searchCalls, []);
  const generation = await service.prepare(owner, prepareKey, intent);
  assert.deepEqual(await service.prepare(owner, prepareKey, intent), generation);
  await assert.rejects(service.prepare(owner, prepareKey, {
    ...intent, input: { ...intent.input, brief: { ...brief, title: "Different title" } },
  }), { code: "LIGHTTICK_GENERATION_IDEMPOTENCY_MISMATCH" });
  assert.deepEqual(searchCalls, [{
    body: { query: "Introductory Statistics (课程大纲 OR course syllabus)", count: config.maxResults, need_content: true },
    owner: undefined,
  }]);
  const prompt = JSON.parse(generation.messages.find(message => message.role === "user")!.content.split("\nINPUT_JSON=")[1]!);
  assert.deepEqual(prompt.brief, brief);
  assert.equal(prompt.course_reference_candidates.length, 2);
  assert.equal(prompt.course_reference_candidates[1].title, second.title);

  const result = await service.submit(owner, generation.id, "browser-course-references-submit", {
    base_revision: generation.revision, digest: generation.digest, finish_reason: "stop",
    output: JSON.stringify({ ...fixture.document, reference_numbers: [2] }),
  });
  assert.equal(result.status, "succeeded");
  const draft = await work.read(owner, result.business_id);
  assert.deepEqual(draft.output?.course_references, {
    status: "used", sources: [{ title: second.title, url: second.url }],
  });
  assert.deepEqual(draft.output?.brief, brief);
  assert.equal(searchCalls.length, 1);
});
