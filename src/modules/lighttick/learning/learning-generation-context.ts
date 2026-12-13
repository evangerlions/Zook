import { LightTickNativeLearningCourseDocumentSchema } from "../../../generated/openapi/public-contracts.generated.ts";
import type { CourseBrief } from "./learning-route.types.ts";
import { courseDocument, courseLessonCount } from "./learning-route.validation.ts";
import { fail } from "./native-learning.validation.ts";

const minSuggestedLessons = 2;
const maxSuggestedLessons = 24;

function needsLessonCountSuggestion(brief: CourseBrief): boolean {
  return brief.pacing === "self_paced" && brief.lesson_count === undefined;
}

/** 目标先行（F5）：目标装不下时整条缩范围（scoped_out 留痕），不缩标题。 */
export interface CourseOutcomesInput {
  audience?: string;
  prerequisites?: string;
  outcomes: Array<{ statement: string; bloom_process: string; bloom_knowledge: string }>;
}

/** 目标先行路径的课数带宽：2..容量。weeks×sessions 只给容量与节奏，不反向钉死课数。 */
export function outcomesLessonBand(brief: CourseBrief): { min: number; max: number } {
  return { min: minSuggestedLessons, max: needsLessonCountSuggestion(brief) ? maxSuggestedLessons : courseLessonCount(brief) };
}

/** Tighten the model schema to the confirmed schedule or the bounded suggestion range. */
export function courseGenerationContext(brief: CourseBrief, outcomes?: CourseOutcomesInput) {
  const suggested = needsLessonCountSuggestion(brief);
  const count = suggested ? maxSuggestedLessons : courseLessonCount(brief);
  const maxStages = brief.pacing === "weekly" ? brief.weeks! : count;
  // F5：有目标草案时课数退成带宽（min/max 由目标范围决定）；没有目标草案时保持精确等值。
  const band = outcomes ? outcomesLessonBand(brief) : suggested ? { min: minSuggestedLessons, max: count } : { min: count, max: count };
  const schema = structuredClone(LightTickNativeLearningCourseDocumentSchema) as any;
  schema.properties.lessons.minItems = band.min;
  schema.properties.lessons.maxItems = band.max;
  schema.properties.stages.maxItems = maxStages;
  schema.properties.lessons.items.properties.number.maximum = band.max;
  schema.properties.lessons.items.properties.stage.maximum = maxStages;
  schema.properties.lessons.items.properties.minutes.maximum = brief.minutes;
  return {
    schema,
    constraints: {
      ...((suggested || outcomes)
        ? { min_lesson_count: band.min, max_lesson_count: band.max }
        : { lesson_count: count, lesson_numbers: Array.from({ length: count }, (_, i) => i + 1) }),
      max_stages: maxStages,
      min_lesson_minutes: 5,
      max_lesson_minutes: brief.minutes,
      review_required: true,
      final_lesson_must_review: brief.pacing === "self_paced",
    },
  };
}

export function courseDraftResult(input: CourseBrief, raw: Record<string, unknown>, outcomes?: CourseOutcomesInput) {
  let brief = input;
  if (needsLessonCountSuggestion(brief)) {
    if (!Array.isArray(raw.lessons) || raw.lessons.length < minSuggestedLessons || raw.lessons.length > maxSuggestedLessons)
      fail(422, "The suggested lesson count is outside the supported range.");
    brief = { ...brief, lesson_count: raw.lessons.length };
  }
  // F5 缩范围只能砍真实目标：scoped_out 的每一句都必须是被确认过的目标句原文。
  if (outcomes && Array.isArray(raw.scoped_out)) {
    const statements = new Set(outcomes.outcomes.map(outcome => outcome.statement));
    for (const statement of raw.scoped_out as unknown[])
      if (typeof statement !== "string" || !statements.has(statement))
        fail(422, "scoped_out must list dropped outcome statements.");
  }
  return { brief, document: courseDocument(raw, brief, outcomes ? outcomesLessonBand(brief) : undefined) };
}
