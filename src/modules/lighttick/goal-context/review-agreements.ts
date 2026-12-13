import { ApplicationError } from "../../../shared/errors.ts";
import { dateOnly } from "../manual/manual-planning.types.ts";
import type { LightTickRepository } from "../lighttick.repository.ts";
import type { LightTickGoalRow, LightTickOwner } from "../lighttick.types.ts";

export const REVIEW_AGREEMENTS_KEY = "review_agreements";

export interface ReviewAgreementSource {
  kind: "weekly_review" | "reflection";
  id: string;
  version: number;
}

export interface ReviewAgreement {
  id: string;
  version: number;
  source: ReviewAgreementSource;
  scope: "temporary" | "ongoing";
  starts_on: string;
  ends_on: string | null;
  statement: string;
  active: boolean;
  confirmed_at: string;
}

export type ReviewAgreementCommand = Omit<ReviewAgreement, "confirmed_at" | "source"> & {
  goal_version: number;
  source?: ReviewAgreementSource;
};

function invalid(message: string): never {
  throw new ApplicationError(422, "LIGHTTICK_PLAN_CONSTRAINT_FAILED", message);
}

function stale(message: string): never {
  throw new ApplicationError(409, "LIGHTTICK_VERSION_CONFLICT", message);
}

export function agreementHistory(goal: LightTickGoalRow): ReviewAgreement[] {
  return (goal.constraints[REVIEW_AGREEMENTS_KEY] as ReviewAgreement[] | undefined) ?? [];
}

const sourceKey = (source: ReviewAgreementSource) => JSON.stringify([source.kind, source.id, source.version]);

async function sourceWindows(repository: LightTickRepository, owner: LightTickOwner, goalId: string,
  sources: ReviewAgreementSource[]) {
  const kinds = new Set(sources.map(source => source.kind));
  const [reviews, reflections] = await Promise.all([
    kinds.has("weekly_review") ? repository.listReviews(owner) : [],
    kinds.has("reflection") ? repository.listReflections(owner) : [],
  ]);
  const windows = new Map<string, string>();
  for (const review of reviews) {
    if (review.goalId === goalId && review.period === "week" && review.status === "ready")
      windows.set(sourceKey({ kind: "weekly_review", id: review.id, version: review.version }), review.periodEnd.slice(0, 10));
  }
  for (const reflection of reflections) {
    if (reflection.goalId === goalId)
      windows.set(sourceKey({ kind: "reflection", id: reflection.id, version: reflection.version }), reflection.periodEnd.slice(0, 10));
  }
  return windows;
}

export async function assertReviewedSource(repository: LightTickRepository, owner: LightTickOwner, goalId: string,
  source: ReviewAgreementSource, startsOn: string) {
  const end = (await sourceWindows(repository, owner, goalId, [source])).get(sourceKey(source));
  if (!end) stale("This review source is unavailable or its revision changed.");
  if (startsOn <= end) invalid("An agreement starts after its source review window.");
}

function latestRevisions(history: ReviewAgreement[]) {
  return [...new Map(history.map(agreement => [agreement.id, agreement])).values()];
}

export async function applicableReviewAgreements(repository: LightTickRepository, owner: LightTickOwner,
  goal: LightTickGoalRow, start: string, end: string) {
  const candidates = latestRevisions(agreementHistory(goal)).filter(item =>
    item.active && item.starts_on <= end && (item.ends_on === null || item.ends_on >= start));
  const windows = await sourceWindows(repository, owner, goal.id, candidates.map(item => item.source));
  return candidates.filter(item => windows.has(sourceKey(item.source)));
}

export async function reviseReviewAgreement(repository: LightTickRepository, owner: LightTickOwner,
  goal: LightTickGoalRow, input: ReviewAgreementCommand, today: string, now: string): Promise<ReviewAgreement> {
  if (goal.version !== input.goal_version || goal.status !== "active")
    stale("Review the current active goal before saving this agreement.");
  const history = agreementHistory(goal);
  const latest = latestRevisions(history);
  const previous = latest.find(item => item.id === input.id);
  if ((previous?.version ?? 0) !== input.version) stale("This agreement changed. Review its latest revision.");
  if (history.length >= 256) invalid("This goal reached the agreement history limit.");
  if (!input.active) {
    if (!previous?.active) stale("Select an active agreement to withdraw.");
    return { ...previous, version: previous.version + 1, active: false, confirmed_at: now };
  }
  const statement = input.statement.trim();
  if (!statement || statement.length > 160 || /[\u0000-\u001f\u007f]/u.test(statement) ||
      !dateOnly(input.starts_on) || input.starts_on < today ||
      (input.scope === "temporary" ? !dateOnly(input.ends_on) || input.ends_on < input.starts_on ||
        Date.parse(input.ends_on) - Date.parse(input.starts_on) > 6 * 86400000 : input.ends_on !== null))
    invalid("Confirm a short statement and a future window of at most seven days, or explicitly choose ongoing.");
  const source = input.source ?? previous?.source;
  if (!source) invalid("Select the saved review that established this agreement.");
  await assertReviewedSource(repository, owner, goal.id, source, input.starts_on);
  if (latest.filter(item => item.id !== input.id && item.active && (item.ends_on === null || item.ends_on >= today)).length >= 5)
    invalid("Withdraw an existing agreement before saving another.");
  return {
    id: input.id, version: input.version + 1, source, scope: input.scope, starts_on: input.starts_on,
    ends_on: input.ends_on, statement, active: true, confirmed_at: now,
  };
}
