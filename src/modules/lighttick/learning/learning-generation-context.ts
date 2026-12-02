import { LightTickNativeLearningCourseDocumentSchema } from "../../../generated/openapi/public-contracts.generated.ts";
import type { CourseBrief } from "./learning-route.types.ts";
import { courseDocument, courseLessonCount } from "./learning-route.validation.ts";
import { fail } from "./native-learning.validation.ts";

const minSuggestedLessons = 2;
const maxSuggestedLessons = 24;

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
