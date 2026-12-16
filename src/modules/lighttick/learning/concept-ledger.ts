import type { LightTickOwner } from "../lighttick.types.ts";
import type { NativeLearningRepository } from "./native-learning.types.ts";
import {
  conceptId, conceptMasteryLabel, initialConceptState, nextConceptState, objectiveId,
  type ConceptEvent, type ConceptMasteryLabel, type ConceptResult, type CourseConceptRecord,
  type LessonItemRecord,
} from "./concept-ledger.types.ts";

/** 发布态 design 中账本用到的字段（与 LESSON_DESIGN_SCHEMA 对齐，publish 时已校验）。 */
export interface LedgerDesign {
  primary_concept?: unknown;
  objective?: unknown;
  estimated_read_minutes?: unknown;
  estimated_practice_minutes?: unknown;
  covers?: unknown;
}

const text = (value: unknown, max: number) =>
  typeof value === "string" && value.trim() ? value.trim().slice(0, max) : "";
const number = (value: unknown, fallback = 0) =>
  typeof value === "number" && Number.isFinite(value) ? Math.max(0, Math.min(1440, Math.round(value))) : fallback;

/**
 * 发布态 capture：概念行与课节项目行都不可变（ON CONFLICT DO NOTHING），
 * 快照冻结在首次发布；改版产生新 content_version，概念 id 不变则状态延续。
 */
export async function captureLessonLedger(
  repo: NativeLearningRepository,
  owner: LightTickOwner,
  input: {
    routeId: string;
    routeVersion: number;
    lessonId: string;
    lessonNumber: number;
    contentVersion: string;
    design: LedgerDesign | undefined;
    createdAt: string;
  },
) {
  const name = text(input.design?.primary_concept, 200);
  if (!name) return;
  const conceptKey = conceptId(input.routeId, name);
  const objectiveKey = objectiveId(input.routeId, input.lessonNumber);
  const concept: CourseConceptRecord = {
    ...owner, appId: "lighttick",
    routeId: input.routeId,
    conceptId: conceptKey,
    version: input.routeVersion,
    name,
    definition: text(input.design?.objective, 1200),
    firstLesson: input.lessonNumber,
    objectiveIds: [objectiveKey],
    sourceLessonId: input.lessonId,
    contentVersion: input.contentVersion,
    createdAt: input.createdAt,
  };
  await repo.insertCourseConcept(concept);
  const readMinutes = number(input.design?.estimated_read_minutes);
  const practiceMinutes = number(input.design?.estimated_practice_minutes);
  const items: LessonItemRecord[] = ([
    { itemId: "read", kind: "read", minutes: readMinutes, payload: { section: "概念" } },
    { itemId: "demo", kind: "demo", minutes: 0, payload: { section: "示范" } },
    { itemId: "practice", kind: "practice", minutes: practiceMinutes, payload: { section: "练习" } },
    { itemId: "check", kind: "check", minutes: 0, payload: { section: "自查" } },
  ] as const).map(entry => ({
    ...owner, appId: "lighttick",
    lessonId: input.lessonId,
    contentVersion: input.contentVersion,
    itemId: entry.itemId,
    kind: entry.kind,
    objectiveId: objectiveKey,
    minutes: entry.minutes,
    payload: entry.payload,
    createdAt: input.createdAt,
  }));
  await repo.insertLessonItems(items);
}

/** 一次练习命中的概念：本课的主概念 + design.covers 覆盖到的既有课次概念。 */
async function targetConcepts(
  repo: NativeLearningRepository,
  owner: LightTickOwner,
  routeId: string,
  lessonNumber: number,
  design: LedgerDesign | undefined,
) {
  const covers = Array.isArray(design?.covers)
    ? design.covers.filter((n): n is number => typeof n === "number" && n >= 1 && n <= 364)
    : [];
  const numbers = new Set<number>([lessonNumber, ...covers]);
  return (await repo.getCourseConcepts(owner, routeId)).filter(c => numbers.has(c.firstLesson));
}

async function applyEvent(
  repo: NativeLearningRepository,
  owner: LightTickOwner,
  routeId: string,
  concept: CourseConceptRecord,
  event: ConceptEvent,
  source: { lessonNumber: number; contentVersion: string },
) {
  const existing = await repo.getConceptState(owner, routeId, concept.conceptId);
  const next = nextConceptState(existing ?? initialConceptState(routeId, concept.conceptId, event.at), event);
  await repo.saveConceptState({ ...next, ...owner, appId: "lighttick" });
  if (event.kind === "result" && next.nextReviewAt) {
    await repo.saveReviewQueue({
      ...owner, appId: "lighttick",
      routeId, conceptId: concept.conceptId,
      dueOn: next.nextReviewAt,
      sourceLesson: source.lessonNumber,
      sourceContentVersion: source.contentVersion,
      reason: event.result === "needs_revision" ? "retest_failed" : "scheduled",
      updatedAt: event.at,
    });
  }
}

/** 练习提交：exposure+1，untouched→practiced（§8.1）。 */
export async function recordConceptSubmission(
  repo: NativeLearningRepository,
  owner: LightTickOwner,
  input: { routeId: string; lessonNumber: number; contentVersion: string; design: LedgerDesign | undefined; at: string },
) {
  for (const concept of await targetConcepts(repo, owner, input.routeId, input.lessonNumber, input.design)) {
    await applyEvent(repo, owner, input.routeId, concept, { kind: "submitted", at: input.at },
      { lessonNumber: input.lessonNumber, contentVersion: input.contentVersion });
  }
}

/** 练习判定落账：驱动状态机与复习阶梯。needs_review 不撤销「学完」事实（本函数不写 completed）。 */
export async function recordConceptResult(
  repo: NativeLearningRepository,
  owner: LightTickOwner,
  input: {
    routeId: string;
    lessonNumber: number;
    contentVersion: string;
    design: LedgerDesign | undefined;
    result: ConceptResult;
    assisted: boolean | null;
    at: string;
    date: string;
  },
) {
  for (const concept of await targetConcepts(repo, owner, input.routeId, input.lessonNumber, input.design)) {
    await applyEvent(repo, owner, input.routeId, concept,
      { kind: "result", at: input.at, date: input.date, result: input.result, assisted: input.assisted },
      { lessonNumber: input.lessonNumber, contentVersion: input.contentVersion });
  }
}

/** 课次 → 展示标签（练过／独立通过／待复习）。未练课次无标签。 */
export async function routeMasteryLabels(
  repo: NativeLearningRepository,
  owner: LightTickOwner,
  routeId: string,
  today: string,
): Promise<Map<number, ConceptMasteryLabel>> {
  const concepts = await repo.getCourseConcepts(owner, routeId);
  const states = await repo.getConceptStates(owner, routeId);
  const labels = new Map<number, ConceptMasteryLabel>();
  for (const concept of concepts) {
    const label = conceptMasteryLabel(states.find(s => s.conceptId === concept.conceptId), today);
    if (label) labels.set(concept.firstLesson, label);
  }
  return labels;
}

/**
 * 到期复习积压（§8.3）：到期（due_on ≤ 窗口末）但既未排进本次草案、也无在途复习安排的概念数，
 * UI 说明「还有 N 项待复习」，超出 maxItems 的到期项顺延下一窗口。
 */
export async function reviewBacklog(
  repo: NativeLearningRepository,
  owner: LightTickOwner,
  routeId: string,
  periodEnd: string,
  scheduledConceptIds: Iterable<string>,
  pendingConceptIds: Iterable<string>,
) {
  const scheduled = new Set(scheduledConceptIds);
  const pending = new Set(pendingConceptIds);
  return (await repo.listReviewQueue(owner, routeId)).filter(row =>
    row.dueOn <= periodEnd && !scheduled.has(row.conceptId) && !pending.has(row.conceptId)).length;
}

/**
 * 独立性判定（代码规则，不做模型推断）：提交物若抄了本课「参考分析」的成段原文，
 * 视为用过参考分析（assisted）。30 连续字符为界——短引用属正常引用，成段照抄才算。
 */
export function quotesReferenceAnalysis(submission: string, content: string): boolean {
  const start = content.indexOf("参考分析");
  if (start < 0) return false;
  const next = content.indexOf("自查", start + 4);
  const section = content.slice(start, next > start ? next : undefined);
  const squash = (value: string) => value.replace(/\s+/gu, "");
  const reference = squash(section), own = squash(submission);
  if (reference.length < 30 || !own) return false;
  for (let i = 0; i + 30 <= reference.length; i += 10) {
    if (own.includes(reference.slice(i, i + 30))) return true;
  }
  return false;
}
