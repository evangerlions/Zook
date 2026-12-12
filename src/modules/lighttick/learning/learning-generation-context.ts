import { LightTickNativeLearningCourseDocumentSchema } from "../../../generated/openapi/public-contracts.generated.ts";
import type { CourseReferenceSearchResult } from "./course-reference-search.ts";
import type { CourseBrief, CourseDocument } from "./learning-route.types.ts";
import { courseDocument, courseLessonCount } from "./learning-route.validation.ts";
import { fail } from "./native-learning.validation.ts";

const minSuggestedLessons = 2;
const maxSuggestedLessons = 24;
const courseUrl = /https?:\/\/[^\s<>\\)\]"，。；]+/gi;

function courseUrls(value: CourseBrief | CourseDocument) {
  return Array.from(JSON.stringify(value).matchAll(courseUrl), ([url]) => url!.replace(/[.,!?;:]+$/u, ""));
}

function needsLessonCountSuggestion(brief: CourseBrief): boolean {
  return brief.pacing === "self_paced" && brief.lesson_count === undefined;
}

/** Tighten the model schema to the confirmed schedule or the bounded suggestion range. */
export function courseGenerationContext(brief: CourseBrief) {
  const suggested = needsLessonCountSuggestion(brief);
  const count = suggested ? maxSuggestedLessons : courseLessonCount(brief);
  const maxStages = brief.pacing === "weekly" ? brief.weeks! : count;
  const schema = structuredClone(LightTickNativeLearningCourseDocumentSchema) as any;
  schema.properties.lessons.minItems = suggested ? minSuggestedLessons : count;
  schema.properties.lessons.maxItems = count;
  schema.properties.stages.maxItems = maxStages;
  schema.properties.lessons.items.properties.number.maximum = count;
  schema.properties.lessons.items.properties.stage.maximum = maxStages;
  schema.properties.lessons.items.properties.minutes.maximum = brief.minutes;
  return {
    schema,
    constraints: {
      ...(suggested
        ? { min_lesson_count: minSuggestedLessons, max_lesson_count: maxSuggestedLessons }
        : { lesson_count: count, lesson_numbers: Array.from({ length: count }, (_, i) => i + 1) }),
      max_stages: maxStages,
      min_lesson_minutes: 5,
      max_lesson_minutes: brief.minutes,
      review_required: true,
      final_lesson_must_review: brief.pacing === "self_paced",
    },
  };
}

export function courseDraftResult(input: CourseBrief, raw: Record<string, unknown>) {
  let brief = input;
  if (needsLessonCountSuggestion(brief)) {
    if (!Array.isArray(raw.lessons) || raw.lessons.length < minSuggestedLessons || raw.lessons.length > maxSuggestedLessons)
      fail(422, "The suggested lesson count is outside the supported range.");
    brief = { ...brief, lesson_count: raw.lessons.length };
  }
  return { brief, document: courseDocument(raw, brief) };
}

export function courseReferenceSelection(search: CourseReferenceSearchResult | undefined, numbers: unknown,
  brief: CourseBrief, document: CourseDocument) {
  if (!search && numbers === undefined) return;
  if (search) {
    const supplied = new Set(courseUrls(brief));
    for (const url of courseUrls(document)) {
      if (!supplied.has(url)) fail(422, "Course outline links must come from the confirmed brief. Select search results by number.");
    }
  }
  const candidates = search?.candidates ?? [];
  if (numbers !== undefined &&
      (!candidates.length || !Array.isArray(numbers) || numbers.length > candidates.length ||
        new Set(numbers).size !== numbers.length ||
        numbers.some(number => !Number.isInteger(number) || number < 1 || number > candidates.length)))
    fail(422, "Course references must select supplied candidates.");
  if (!search) return;
  const sources = (Array.isArray(numbers) ? numbers : []).map(number => {
    const { title, url } = candidates[number - 1]!;
    return { title, url };
  });
  const status = search.status === "available" ? (sources.length ? "used" : "not_used") : search.status;
  return { status, sources };
}
