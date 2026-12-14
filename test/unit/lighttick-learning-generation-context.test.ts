import test from "node:test";
import assert from "node:assert/strict";
import { courseGenerationContext } from "../../src/modules/lighttick/learning/learning-generation-context.ts";
import { LightTickNativeLearningCourseDocumentSchema } from "../../src/generated/openapi/public-contracts.generated.ts";
import { courseBrief } from "../../src/modules/lighttick/learning/learning-route.validation.ts";
import { routeFixture } from "../support/learning-route-fixture.ts";
import { InMemoryLightTickRepository } from "../../src/testing/in-memory-lighttick-repository.ts";
import { InMemoryJobQueue } from "../../src/infrastructure/queue/bullmq/in-memory-queue.ts";
import { NativeLearningService } from "../../src/modules/lighttick/learning/native-learning.service.ts";
import { LearningRouteService } from "../../src/modules/lighttick/learning/learning-route.service.ts";
import { LearningWorkService } from "../../src/modules/lighttick/learning/learning-work.service.ts";
import { LearningWorkRunner } from "../../src/modules/lighttick/learning/learning-work.runner.ts";
import { prepareLearningGeneration, validateLearningGeneration } from "../../src/modules/lighttick/learning/learning-work-generation.ts";
import { LIGHTTICK_AI_SCENES } from "../../src/modules/lighttick/ai/lighttick-ai-scenes.ts";
import type { CourseReferenceSearchResult } from "../../src/modules/lighttick/learning/course-reference-search.ts";

const owner = { appId: "lighttick" as const, userId: "course-context-synthetic" };
test("confirmed schedule tightens model schema without mutating the public contract", () => {
  const original = JSON.stringify(LightTickNativeLearningCourseDocumentSchema);
  for (const b of [
    { ...routeFixture().brief, pacing: "weekly", weeks: 4, sessions: 2 },
    { ...routeFixture().brief, pacing: "self_paced", lesson_count: 8 },
    { ...routeFixture().brief, pacing: "weekly", weeks: 1, sessions: 1 },
  ]) {
    const brief = courseBrief(b), { constraints, schema } = courseGenerationContext(brief);
    const count = brief.pacing === "weekly" ? brief.weeks! * brief.sessions! : brief.lesson_count!;
    assert.equal(constraints.lesson_count, count);
    assert.equal(schema.properties.lessons.minItems, count);
    assert.equal(schema.properties.lessons.maxItems, count);
    assert.equal(schema.properties.lessons.items.properties.minutes.maximum, brief.minutes);
    assert.equal(schema.properties.stages.maxItems, brief.pacing === "weekly" ? brief.weeks : count);
    assert.deepEqual(constraints.lesson_numbers, Array.from({ length: count }, (_, i) => i + 1));
  }
  assert.equal(JSON.stringify(LightTickNativeLearningCourseDocumentSchema), original);
});

test("actual runner sends exact weekly count to provider and continues rejecting shortened output", async () => {
  const repo = new InMemoryLightTickRepository(), queue = new InMemoryJobQueue();
  const native = new NativeLearningService(repo, true), service = new LearningWorkService(new LearningRouteService(native), queue);
  const brief = { ...routeFixture().brief, pacing: "weekly", weeks: 4, sessions: 2 };
  let calls = 0;
  const runner = new LearningWorkRunner(service, { complete: async (request: any) => {
    calls++;
    const user = request.messages[1].content;
    const constraints = JSON.parse(user.match(/COURSE_CONSTRAINTS=([^\n]+)/)[1]);
    const schema = JSON.parse(user.match(/OUTPUT_JSON_SCHEMA=([^\n]+)/)[1]);
    assert.equal(constraints.lesson_count, 8);
    assert.equal(schema.properties.lessons.minItems, 8);
    assert.equal(schema.properties.lessons.maxItems, 8);
    assert.match(user, /review occupies one of these lessons/);
    // A model that still returns only two lessons must fail rather than be padded or published.
    return { text: JSON.stringify(routeFixture().document), provider: "synthetic", providerModel: "fixture" };
  } } as any, { readFile: async () => "", fetchUrl: async () => "" });
  const work = await service.create(owner, { kind: "route_draft", route_id: "plan-context-weekly", base_revision: 0, brief }, "context-weekly-original");
  await runner.execute(owner, work.id);
  const result = await service.read(owner, work.id);
  assert.equal(calls, 1);
  assert.equal(result.error_code, "LEARNING_OUTPUT_INVALID");
  assert.equal(result.output, null);
  assert.equal(await repo.learningRoutes.getLearningRoute(owner, "plan-context-weekly"), undefined);
});

test("a complete eight-lesson response is accepted as a draft without publication", async () => {
  const repo = new InMemoryLightTickRepository(), queue = new InMemoryJobQueue();
  const native = new NativeLearningService(repo, true), service = new LearningWorkService(new LearningRouteService(native), queue);
  const fixture = routeFixture(), brief = { ...fixture.brief, pacing: "weekly", weeks: 4, sessions: 2 };
  const document = { ...fixture.document, lessons: Array.from({ length: 8 }, (_, i) => ({
    ...fixture.document.lessons[0], number: i + 1, stage: i < 4 ? 1 : 2, kind: i === 7 ? "review" : "lesson", requires: i ? [i] : [],
  })) };
  const runner = new LearningWorkRunner(service, { complete: async () => ({ text: JSON.stringify(document), provider: "synthetic", providerModel: "fixture" }) } as any,
    { readFile: async () => "", fetchUrl: async () => "" });
  const work = await service.create(owner, { kind: "route_draft", route_id: "plan-context-eight", base_revision: 0, brief }, "context-eight-original");
  await runner.execute(owner, work.id);
  const result = await service.read(owner, work.id);
  assert.equal(result.status, "succeeded");
  assert.equal(result.output!.document.lessons.length, 8);
  assert.equal(await repo.learningRoutes.getLearningRoute(owner, "plan-context-eight"), undefined);
});

test("a new self-paced course uses the model's bounded count and adopts the resolved brief", async () => {
  const repo = new InMemoryLightTickRepository(), queue = new InMemoryJobQueue();
  const native = new NativeLearningService(repo, true), service = new LearningWorkService(new LearningRouteService(native), queue);
  const fixture = routeFixture();
  const { lesson_count: explicitCount, ...brief } = fixture.brief;
  const document = { ...fixture.document, lessons: [
    fixture.document.lessons[0],
    { ...fixture.document.lessons[0], number: 2, requires: [1] },
    { ...fixture.document.lessons[1], number: 3, requires: [1, 2] },
  ] };
  const output = { text: JSON.stringify(document), provider: "synthetic", providerModel: "fixture" };
  const runner = new LearningWorkRunner(service, { complete: async (request: any) => {
    const prompt = request.messages[1].content;
    assert.match(prompt, /"min_lesson_count":2,"max_lesson_count":24/);
    assert.match(prompt, /"goal":"Apply a concept","level":"Beginner"/);
    return output;
  } } as any, { readFile: async () => "", fetchUrl: async () => "" });
  const request = { kind: "route_draft", route_id: "plan-context-suggested", base_revision: 0, brief };
  const work = await service.create(owner, request, "context-suggested-create");
  const stored = (await service.store.get(owner, work.id))!;
  const prepared = prepareLearningGeneration(stored, [], LIGHTTICK_AI_SCENES.learning_route);
  assert.equal(prepared.schema.properties.lessons.minItems, 2);
  assert.equal(prepared.schema.properties.lessons.maxItems, 24);
  assert.match(prepared.request.messages[1].content, /"max_lesson_count":24/);
  assert.deepEqual(validateLearningGeneration(prepared, output).brief, { ...brief, lesson_count: 3 });
  for (const lessons of [document.lessons.slice(0, 1), Array(25).fill(document.lessons[0])]) {
    assert.throws(() => validateLearningGeneration(prepared, { ...output, text: JSON.stringify({ ...document, lessons }) }), /suggested lesson count/);
  }
  const exact = { ...prepared, work: { ...stored, input: { ...stored.input, brief: { ...brief, lesson_count: explicitCount } } } };
  assert.throws(() => validateLearningGeneration(exact, output), /Lesson count must match/);
  await runner.execute(owner, work.id);
  const ready = await service.read(owner, work.id);
  assert.equal(ready.status, "succeeded");
  assert.equal(ready.output!.brief.lesson_count, 3);
  assert.equal(await repo.learningRoutes.getLearningRoute(owner, request.route_id), undefined);
  const adopted = await service.adopt(owner, work.id, {
    base_revision: ready.revision, base_route_revision: 0, expected_digest: ready.output_digest,
  }, "context-suggested-adopt");
  assert.equal(adopted.result.brief.lesson_count, 3);
  assert.equal(adopted.result.published_version, 0);
  await assert.rejects(service.create(owner, { ...request, base_revision: 1 }, "context-existing-omit"));
  assert.throws(() => courseBrief(brief));
});

const publicCourseCandidates: CourseReferenceSearchResult = { status: "available", candidates: [
  { title: "Foundations of Statistics", url: "https://college.edu/courses/statistics", summary: "The syllabus starts with sample variability, then introduces sampling distributions." },
  { title: "Applied Statistics", url: "https://academy.org/courses/applied-statistics", summary: "The curriculum assesses data interpretation through short exercises." },
] };

async function courseReferenceWork() {
  const repo = new InMemoryLightTickRepository();
  const native = new NativeLearningService(repo, true);
  const service = new LearningWorkService(new LearningRouteService(native), new InMemoryJobQueue());
  const { document } = routeFixture();
  const brief = { title: "Statistics", goal: "Interpret my team's weekly metrics", level: "Comfortable with means", minutes: 20, pacing: "weekly", weeks: 2, sessions: 1 };
  const row = await service.create(owner, { kind: "route_draft", route_id: "plan-context-references", base_revision: 0, brief }, "course-references-create");
  const work = (await service.store.get(owner, row.id))!;
  return { work, brief, document };
}

const modelResult = (output: unknown) => ({ text: JSON.stringify(output), finishReason: "stop", provider: "synthetic", providerModel: "fixture" });

test("course model receives numbered excerpts and only server-resolved citations can enter its result", async () => {
  const { work, brief, document } = await courseReferenceWork();
  const prepared = prepareLearningGeneration({ ...work, courseReferenceSearch: publicCourseCandidates }, [], LIGHTTICK_AI_SCENES.learning_route);
  const prompt = prepared.request.messages[1]!.content!;
  const promptInput = JSON.parse(prompt.split("\nINPUT_JSON=").at(-1)!);
  assert.deepEqual(promptInput.brief, brief);
  assert.deepEqual(promptInput.course_reference_candidates, publicCourseCandidates.candidates.map(({ title, summary }, i) => ({ number: i + 1, title, summary })));
  assert.doesNotMatch(prompt, /https:\/\/(?:college\.edu|academy\.org)/);
  assert.deepEqual(prepared.schema.properties.reference_numbers.items, { type: "integer", minimum: 1, maximum: 2 });

  const result = validateLearningGeneration(prepared, modelResult({ ...document, reference_numbers: [2] }));
  assert.deepEqual(result.brief, brief);
  assert.deepEqual(result.document, document);
  const { title, url } = publicCourseCandidates.candidates[1]!;
  assert.deepEqual(result.course_references, { status: "used", sources: [{ title, url }] });

  for (const reference_numbers of [[2, 2], [3], [0], [url], ["2"], null]) {
    assert.throws(() => validateLearningGeneration(prepared, modelResult({ ...document, reference_numbers })), { statusCode: 422 });
  }
  assert.throws(() => validateLearningGeneration(prepared, modelResult({ ...document,
    course_references: { status: "used", sources: [{ title: "Invented source", url: "https://unverified.example/source" }] },
  })), { statusCode: 422 });
  assert.throws(() => validateLearningGeneration(prepared, modelResult({ ...document,
    prerequisites: "Read https://unverified.example/source before studying.", reference_numbers: [2],
  })), { statusCode: 422 });

  const confirmedResource = "https://learner.example/resources/statistics";
  const documented = prepareLearningGeneration({ ...work, courseReferenceSearch: publicCourseCandidates,
    input: { ...work.input, brief: { ...brief, goal: `${brief.goal} using ${confirmedResource}` } },
  }, [], LIGHTTICK_AI_SCENES.learning_route);
  assert.doesNotThrow(() => validateLearningGeneration(documented, modelResult({ ...document,
    prerequisites: `Use the learner's resource at ${confirmedResource}.`, reference_numbers: [2],
  })));
});

test("missing or unused course references leave the confirmed brief and curriculum intact", async () => {
  const { work, brief, document } = await courseReferenceWork();
  const cases = [
    { search: { status: "unavailable", candidates: [] }, expected: "unavailable" },
    { search: { status: "no_matches", candidates: [] }, expected: "no_matches" },
    { search: publicCourseCandidates, expected: "not_used" },
    { search: undefined, expected: undefined },
  ] as const;
  for (const { search, expected } of cases) {
    const courseReferenceSearch = search && { status: search.status, candidates: [...search.candidates] };
    const prepared = prepareLearningGeneration({ ...work, courseReferenceSearch }, [], LIGHTTICK_AI_SCENES.learning_route);
    if (search?.status !== "available") assert.equal(prepared.schema.properties.reference_numbers, undefined);
    const result = validateLearningGeneration(prepared, modelResult(document));
    assert.deepEqual(result.brief, brief);
    assert.deepEqual(result.document, document);
    assert.deepEqual(result.course_references, expected ? { status: expected, sources: [] } : undefined);
  }
});
