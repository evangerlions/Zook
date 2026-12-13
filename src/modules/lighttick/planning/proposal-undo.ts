import { ApplicationError } from "../../../shared/errors.ts";
import { randomId } from "../../../shared/utils.ts";
import { assertScheduledCapacity } from "../goal-context/confirmed-conditions.ts";
import { resolveGoalConditions } from "../goal-context/resolve-conditions.ts";
import type { LightTickChangeProposalRow, LightTickGoalRow, LightTickOwner, LightTickPlanRow, LightTickTaskRow } from "../lighttick.types.ts";
import type { LightTickRepository } from "../lighttick.repository.ts";
import { subjectIdForPlan } from "./goal-subjects.ts";
import { assertWeeklyPlanningCapacity } from "./weekly-capacity.ts";

export const PROPOSAL_UNDO_RECEIPT = "undo_receipt";
const undoDuration = 24 * 60 * 60 * 1000;

interface EstimateUndoReceipt {
  applied_plan_id: string;
  plan_version: number;
  goal_version: number;
  profile_version: number;
  budget_version: number;
  task_id: string;
  task_version: number;
  previous_estimate: number;
  expires_at: string;
  undone_at?: string;
}

type UndoState = "available" | "unsupported" | "expired" | "started" | "changed" | "undone";

export function undoReceipt(proposal: LightTickChangeProposalRow): EstimateUndoReceipt | undefined {
  return proposal.status === "accepted" ? proposal.impact[PROPOSAL_UNDO_RECEIPT] as EstimateUndoReceipt | undefined : undefined;
}

function unstarted(task: LightTickTaskRow) {
  return task.status === "pending" && !task.startedAt && !task.completedAt && !task.executionProgress &&
    !task.actualMinutes && !task.lessonSource && !task.learningTarget;
}

export async function recordEstimateUndo(repository: LightTickRepository, owner: LightTickOwner,
  goal: LightTickGoalRow, plan: LightTickPlanRow, before: LightTickTaskRow, applied: LightTickTaskRow, time: string) {
  if (!unstarted(before) || before.estimatedMinutes === null || before.estimatedMinutes < 1 ||
      applied.estimatedMinutes === before.estimatedMinutes) return undefined;
  const profile = await repository.getProfile(owner);
  const budget = await repository.getWeeklyPlanningBudget(owner);
  return {
    applied_plan_id: plan.id, plan_version: plan.version, goal_version: goal.version,
    profile_version: profile?.version ?? 0, budget_version: budget?.version ?? 0,
    task_id: before.id, task_version: applied.version, previous_estimate: before.estimatedMinutes,
    expires_at: new Date(Date.parse(time) + undoDuration).toISOString(),
  } satisfies EstimateUndoReceipt;
}

async function inspectUndo(repository: LightTickRepository, owner: LightTickOwner, proposal: LightTickChangeProposalRow,
  now: Date) {
  const receipt = undoReceipt(proposal);
  if (!receipt) return { state: "unsupported" as const };
  if (receipt.undone_at) return { state: "undone" as const, receipt };
  if (+now >= Date.parse(receipt.expires_at)) return { state: "expired" as const, receipt };
  const task = await repository.getTask(owner, receipt.task_id);
  if (task && !unstarted(task)) return { state: "started" as const, receipt };
  const plan = await repository.getPlan(owner, receipt.applied_plan_id);
  const goal = task ? await repository.getGoal(owner, task.goalId) : undefined;
  const profile = await repository.getProfile(owner);
  const budget = await repository.getWeeklyPlanningBudget(owner);
  if (!task || !plan || !goal || task.planId !== plan.id || plan.goalId !== goal.id ||
      plan.source !== `proposal:${proposal.id}` || plan.status !== "active" || goal.status !== "active" ||
      task.version !== receipt.task_version || plan.version !== receipt.plan_version || goal.version !== receipt.goal_version ||
      (profile?.version ?? 0) !== receipt.profile_version || (budget?.version ?? 0) !== receipt.budget_version) {
    return { state: "changed" as const, receipt };
  }
  return { state: "available" as const, receipt, task, plan, goal, timezone: profile?.timezone ?? "UTC" };
}

export async function proposalUndoAvailability(repository: LightTickRepository, owner: LightTickOwner,
  proposal: LightTickChangeProposalRow, now: Date) {
  if (proposal.status !== "accepted") return undefined;
  const { state, receipt } = await inspectUndo(repository, owner, proposal, now);
  return { state, ...(receipt ? {
    applied_plan_id: receipt.applied_plan_id, expires_at: receipt.expires_at,
    ...(receipt.undone_at ? { undone_at: receipt.undone_at } : {}),
  } : {}) };
}

const undoMessage: Record<Exclude<UndoState, "available">, string> = {
  unsupported: "This proposal has no eligible single-action estimate to restore. Review the current plan.",
  expired: "The 24-hour undo window ended. Review the current plan.",
  started: "The affected action has already started or changed execution state. Review the current plan.",
  changed: "The plan, action or planning conditions changed. Review the current plan.",
  undone: "This proposal was already undone.",
};

export async function undoAppliedEstimate(repository: LightTickRepository, owner: LightTickOwner,
  proposal: LightTickChangeProposalRow, now: Date) {
  const current = await inspectUndo(repository, owner, proposal, now);
  if (current.state !== "available") {
    throw new ApplicationError(409, "LIGHTTICK_PROPOSAL_STALE", undoMessage[current.state]);
  }
  const { receipt, task, plan, goal, timezone } = current;
  const timestamp = now.toISOString();
  const original = { ...task, estimatedMinutes: receipt.previous_estimate, updatedAt: timestamp };
  const allTasks = await repository.listTasks(owner);
  const replacing = new Set([task.id]);
  try {
    await assertWeeklyPlanningCapacity(repository, owner, [{ ...original, sourceTaskId: task.id,
      subjectId: subjectIdForPlan(plan) }], { existing: allTasks, replacing, timezone, now });
    assertScheduledCapacity(await resolveGoalConditions(repository, owner, goal), [original], allTasks, replacing, timezone);
  } catch (error) {
    if (error instanceof ApplicationError && error.statusCode < 500) {
      throw new ApplicationError(409, "LIGHTTICK_PROPOSAL_STALE", undoMessage.changed);
    }
    throw error;
  }
  const event = { ...owner, id: randomId("lighttick_event"), aggregateType: "task", aggregateId: task.id,
    eventType: "proposal_undone", aggregateVersion: task.version + 1,
    payload: { proposal_id: proposal.id, restored_estimate: receipt.previous_estimate }, occurredAt: timestamp, createdAt: timestamp };
  await repository.saveTask(original, { event, change: { ...owner, entityType: "task", entityId: task.id,
    entityVersion: task.version + 1, operation: "upsert",
    snapshot: { plan_id: plan.id, status: task.status, estimated_duration_minutes: receipt.previous_estimate }, changedAt: timestamp,
  } }, task.version);
  await repository.savePlan({ ...plan, updatedAt: timestamp }, {
    event: { ...event, id: randomId("lighttick_event"), aggregateType: "plan", aggregateId: plan.id,
      aggregateVersion: plan.version + 1, eventType: "plan_proposal_undone" },
    change: { ...owner, entityType: "plan", entityId: plan.id, entityVersion: plan.version + 1, operation: "upsert",
      snapshot: { status: plan.status }, changedAt: timestamp },
  }, plan.version);
  return repository.saveProposal({ ...proposal, updatedAt: timestamp,
    impact: { ...proposal.impact, [PROPOSAL_UNDO_RECEIPT]: { ...receipt, undone_at: timestamp } },
  }, proposal.version);
}
