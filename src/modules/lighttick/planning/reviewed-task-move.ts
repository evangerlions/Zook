import { ApplicationError } from "../../../shared/errors.ts";
import { randomId } from "../../../shared/utils.ts";
import type { LightTickRepository } from "../lighttick.repository.ts";
import type { LightTickGoalRow, LightTickPlanRow, LightTickTaskRow } from "../lighttick.types.ts";
import { taskAwaitingExternalInput, taskExecutionProgressData, taskHasTransferredRemainingWork, taskRemainingEstimate } from "../lighttick-task-progress.ts";
import { assertOrdinaryTaskDateRange } from "./roadmap-placement.ts";

export function isReviewableTaskMove(task: LightTickTaskRow, plan: LightTickPlanRow, goal: LightTickGoalRow) {
  return goal.status === "active" && task.status === "pending" && !task.startedAt && !task.lessonSource &&
    plan.status === "active" && plan.source !== "learning_schedule" && plan.source !== "deterministic_template" &&
    !taskAwaitingExternalInput(task) && !taskHasTransferredRemainingWork(task) &&
    !(task.executionProgress && taskRemainingEstimate(task) === undefined) &&
    !(goal.constraints.growth_practice === "work_report" && task.title === "60 秒工作汇报练习");
}

export function assertReviewedTaskMoveDate(goal: LightTickGoalRow, plan: LightTickPlanRow, date: string, today: string) {
  if (date < today || date < plan.periodStart.slice(0, 10) || date > plan.periodEnd.slice(0, 10))
    throw new ApplicationError(422, "LIGHTTICK_PLAN_CONSTRAINT_FAILED", "Choose a date from today within the existing confirmed plan.");
  assertOrdinaryTaskDateRange(goal, plan, date);
}

export async function saveReviewedTaskMove(repository: LightTickRepository, task: LightTickTaskRow, date: string,
  timestamp: string, source: "condition_review" | "confirmed_plan_review") {
  const { appId, userId, id, status } = task;
  const owner = { appId, userId };
  const version = task.version + 1;
  return repository.saveTask({ ...task, scheduledFor: date, updatedAt: timestamp }, {
    event: { ...owner, id: randomId("lighttick_event"), aggregateType: "task", aggregateId: id,
      eventType: "task_reschedule", aggregateVersion: version, occurredAt: timestamp, createdAt: timestamp,
      payload: { action: "reschedule", source, previous_scheduled_for: task.scheduledFor, scheduled_for: date } },
    change: { ...owner, entityType: "task", entityId: id, entityVersion: version, operation: "upsert", changedAt: timestamp,
      snapshot: { id, version, status, scheduled_for: date,
        ...(task.executionProgress ? { execution_progress: taskExecutionProgressData(task.executionProgress) ?? null } : {}) } },
  }, task.version);
}
