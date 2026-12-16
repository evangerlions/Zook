import { digest } from "./native-learning.validation.ts";

/**
 * 概念账本（AINovel 借鉴批次 4，v2 §4.2/§8）。
 *
 * 判定尽量交给代码：状态机、复习阶梯、独立性判定全部是确定性规则，不做模型推断。
 * 误报比漏报贵——无法核对独立性时留档 `unverified`，只到「练过」，不升「独立通过」。
 * 「needs_review」只影响复习队列与展示标签，不撤销已确认的「学完」事实
 * （completed 存于 native_learning_private，本模块永不写入）。
 */

export type ConceptLevel = "untouched" | "practiced" | "independent" | "needs_review";
/** independent=无辅助且达标；assisted=用过提示/参考分析/反馈订正；unverified=证据不可得，留档不升级。 */
export type ConceptIndependence = "independent" | "assisted" | "unverified";
export type ConceptResult = "meets_standard" | "needs_revision" | "insufficient_evidence";
/** 界面只出现这三态；untouched 不出标签。 */
export type ConceptMasteryLabel = "practiced" | "independent" | "needs_review";

export interface CourseConceptRecord {
  appId: "lighttick"; userId: string; routeId: string; conceptId: string;
  version: number; name: string; definition: string; firstLesson: number;
  objectiveIds: string[]; sourceLessonId: string; contentVersion: string; createdAt: string;
}

export interface ConceptStateRecord {
  appId: "lighttick"; userId: string; routeId: string; conceptId: string;
  level: ConceptLevel; independence: ConceptIndependence; lastResult: ConceptResult | null;
  lastPracticedAt: string | null; exposureCount: number;
  nextReviewAt: string | null; intervalStep: number; updatedAt: string;
}

export interface ReviewQueueRecord {
  appId: "lighttick"; userId: string; routeId: string; conceptId: string;
  dueOn: string; sourceLesson: number; sourceContentVersion: string;
  reason: "scheduled" | "retest_failed"; updatedAt: string;
}

export interface LessonItemRecord {
  appId: "lighttick"; userId: string; lessonId: string; contentVersion: string;
  itemId: string; kind: "read" | "demo" | "practice" | "check";
  objectiveId: string; minutes: number; payload: Record<string, unknown>; createdAt: string;
}

/** 固定复习阶梯（§8.2）：答对进一档、答错退一档；每概念平均复习 ≥3 次前不上 FSRS。 */
export const REVIEW_INTERVALS = [1, 3, 7, 16, 35] as const;

const normalizeConceptName = (name: string) => name.trim().replace(/\s+/gu, " ").toLowerCase();
/** 稳定概念 id：digest(route_id, primary_concept)。课节改标题即新概念，旧状态保留但不再被调度。 */
export function conceptId(routeId: string, name: string) {
  return "con-" + digest([routeId, normalizeConceptName(name)]).slice(0, 40);
}
export function objectiveId(routeId: string, lessonNumber: number) {
  return "obj-" + digest([routeId, "objective", String(lessonNumber)]).slice(0, 40);
}

export type ConceptEvent =
  | { kind: "submitted"; at: string }
  | {
      kind: "result";
      at: string;
      /** 账号时区的业务日期 YYYY-MM-DD，阶梯按业务日推进。 */
      date: string;
      result: ConceptResult;
      /** true=确认用过辅助；false=确认独立完成；null=证据不可得（unverified 留档）。 */
      assisted: boolean | null;
    };

function addDays(date: string, days: number) {
  return new Date(Date.parse(date + "T00:00:00.000Z") + days * 86_400_000).toISOString().slice(0, 10);
}

export function initialConceptState(routeId: string, conceptIdValue: string, at: string): ConceptStateRecord {
  return {
    appId: "lighttick", userId: "", routeId, conceptId: conceptIdValue,
    level: "untouched", independence: "unverified", lastResult: null,
    lastPracticedAt: null, exposureCount: 0, nextReviewAt: null, intervalStep: 0, updatedAt: at,
  };
}

/**
 * 状态机（§8，规则写死不做模型推断）：
 * - submitted：exposure+1，untouched→practiced（用过辅助最高只到 practiced 由 result 把关）。
 * - result 达标：确认独立（assisted=false）才升 independent；assisted/unverified 封顶 practiced。
 *   答对进一档（interval_step 上限 4），next_review_at = date + 阶梯[新档]。
 * - result 未达标：needs_revision=答错 → 退一档（下限 0）并置 needs_review；
 *   insufficient_evidence=证据不足 → 不进不退，同档重测（误报比漏报贵，不因无法判定惩罚）。
 */
export function nextConceptState(state: ConceptStateRecord, event: ConceptEvent): ConceptStateRecord {
  const next = { ...state };
  if (event.kind === "submitted") {
    next.exposureCount = state.exposureCount + 1;
    if (state.level === "untouched") next.level = "practiced";
    next.updatedAt = event.at;
    return next;
  }
  next.lastResult = event.result;
  next.lastPracticedAt = event.at;
  next.updatedAt = event.at;
  if (event.result === "meets_standard") {
    next.independence = event.assisted === true ? "assisted" : event.assisted === false ? "independent" : "unverified";
    next.level = event.assisted === false ? "independent" : "practiced";
    // 答对进一档：先按当前档的间隔排下一次（首过 1 天、再过 3 天…），再上移档位。
    next.nextReviewAt = addDays(event.date, REVIEW_INTERVALS[state.intervalStep]!);
    next.intervalStep = Math.min(state.intervalStep + 1, REVIEW_INTERVALS.length - 1);
    return next;
  }
  if (event.result === "needs_revision") {
    next.level = "needs_review";
    next.intervalStep = Math.max(state.intervalStep - 1, 0);
    next.nextReviewAt = addDays(event.date, REVIEW_INTERVALS[next.intervalStep]!);
    return next;
  }
  // insufficient_evidence：同档重测，等级不动。
  next.nextReviewAt = addDays(event.date, REVIEW_INTERVALS[state.intervalStep]!);
  return next;
}

/** 到期未复习也显示「待复习」（§8.1 needs_review ← 到期未复习），但不改写等级、不动「学完」。 */
export function conceptMasteryLabel(state: ConceptStateRecord | undefined, today: string): ConceptMasteryLabel | undefined {
  if (!state || state.level === "untouched") return undefined;
  if (state.level === "needs_review") return "needs_review";
  if (state.nextReviewAt && state.nextReviewAt < today) return "needs_review";
  return state.level === "independent" ? "independent" : "practiced";
}
