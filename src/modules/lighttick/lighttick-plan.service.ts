import type { LightTickRepository } from "./lighttick.repository.ts";
import type { LightTickOwner, LightTickPlanRow, LightTickTaskRow } from "./lighttick.types.ts";
import { transitionGoal, transitionPlan } from "./lighttick-state-machines.ts";
import { ApplicationError } from "../../shared/errors.ts";
import { businessDateAt } from "./lighttick-today.service.ts";
import { randomId } from "../../shared/utils.ts";

import { assertScheduledCapacity } from "./goal-context/confirmed-conditions.ts";
import { resolveGoalConditions } from "./goal-context/resolve-conditions.ts";
import { assertWeeklyPlanningCapacity } from "./planning/weekly-capacity.ts";
import { assertSubjectPlacement, subjectIdForPlan } from "./planning/goal-subjects.ts";
import { assertRoadmapPlacement } from "./planning/roadmap-placement.ts";
import { validateTaskDetails, type TaskDetails } from "./lighttick-task-details.ts";

export interface ProposedTaskInput extends TaskDetails { title: string; estimatedMinutes: number; priority?: number; scheduledFor?: string; }
export interface ProposedPlanInput {
  goalId: string; granularity: LightTickPlanRow["granularity"]; periodStart: string; periodEnd: string;
  source: string; tasks: ProposedTaskInput[]; metadata?: Record<string, unknown>;
}

export class LightTickPlanService {
  constructor(private readonly repository: LightTickRepository, private readonly clock = () => new Date()) {}

  async list(owner: LightTickOwner, goalId?: string): Promise<LightTickPlanRow[]> {
    return await this.repository.listPlans(owner, goalId);
  }

  async createProposed(owner: LightTickOwner, input: ProposedPlanInput): Promise<LightTickPlanRow> {
    const goal = await this.requireGoal(owner, input.goalId);
    if (typeof input.metadata?.subject_id === "string") assertSubjectPlacement(goal, input.metadata.subject_id);
    this.validateTasks(input.tasks);
    const timestamp = this.clock().toISOString();
    const plan: LightTickPlanRow = { ...owner, id: randomId("lighttick_plan"), goalId: input.goalId,
      granularity: input.granularity, status: "proposed", source: input.source,
      periodStart: input.periodStart, periodEnd: input.periodEnd,
      proposal: { ...structuredClone(input.metadata ?? {}), tasks: structuredClone(input.tasks) },
      version: 1, createdAt: timestamp, updatedAt: timestamp };
    return await this.repository.savePlan(plan, this.write(plan, "plan_proposed", 1, timestamp));
  }

  async confirm(owner: LightTickOwner, planId: string, baseVersion: number, planningSessionId?: string, stageId?: string): Promise<{ plan: LightTickPlanRow; tasks: LightTickTaskRow[] }> {
    const current = await this.repository.getPlan(owner, planId);
    if (!current) throw new ApplicationError(404, "LIGHTTICK_RESOURCE_NOT_FOUND", "Plan was not found.");
    if (["manual_native", "local_adoption", "learning_schedule"].includes(current.source))
      throw new ApplicationError(409, "LIGHTTICK_PLAN_CONSTRAINT_FAILED", "Use the manual plan confirmation with its durable receipt.");
    if (current.proposal.planning_session_id && current.proposal.planning_session_id !== planningSessionId)
      throw new ApplicationError(409, "LIGHTTICK_PLANNING_STALE", "Session drafts must be confirmed through their planning session.");
    transitionPlan(current.status as "proposed", "active");
    const taskInputs = Array.isArray(current.proposal.tasks) ? current.proposal.tasks as unknown as ProposedTaskInput[] : [];
    this.validateTasks(taskInputs); const timestamp = this.clock().toISOString();
    return await this.repository.transaction(owner, async () => {
      await this.repository.lockPlanningOwner(owner);
      const timezone = (await this.repository.getProfile(owner))?.timezone ?? "UTC";
      const key = (title: string, date?: string, fallback = current.periodStart) => `${title.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase()}|${
        date ? (date.length === 10 ? date : businessDateAt(new Date(date), timezone)) : fallback}`;
      const allTasks = await this.repository.listTasks(owner);
      const existing = allTasks.filter(t => t.goalId === current.goalId && t.status !== "cancelled");
      const subjectId = subjectIdForPlan(current);
      const scopedPlans = new Map((await this.repository.listPlans(owner, current.goalId)).map(plan => [plan.id, plan]));
      const seen = new Set(existing.flatMap(task => {
        const plan = scopedPlans.get(task.planId);
        return (plan ? subjectIdForPlan(plan) : undefined) === subjectId ?
          [key(task.title, task.scheduledFor, plan?.periodStart)] : [];
      }));
      for (const input of taskInputs) {
        const identity = key(input.title, input.scheduledFor);
        if (seen.has(identity)) throw new ApplicationError(409, "LIGHTTICK_PLAN_CONSTRAINT_FAILED",
          "This goal already has the same task on this date. Edit the draft or adjust the existing task.");
        seen.add(identity);
      }
      const goal = await this.requireGoal(owner, current.goalId);
      if (!["draft","active"].includes(goal.status)) throw new ApplicationError(409,"LIGHTTICK_STATE_TRANSITION_INVALID","Review the stopped goal before creating executable work.");
      if (subjectId) assertSubjectPlacement(goal, subjectId);
      if (stageId) assertRoadmapPlacement(goal, stageId, current.periodStart, current.periodEnd);
      assertScheduledCapacity(await resolveGoalConditions(this.repository, owner, goal),taskInputs,allTasks,new Set(),timezone);
      // Today considers undated actions from this service executable throughout the plan period.
      await assertWeeklyPlanningCapacity(this.repository, owner, taskInputs.map(task => ({
        ...task, goalId: goal.id, ...(subjectId ? { subjectId } : {}),
      })), { existing: allTasks, requireScheduledDate: true });
      if (goal.status === "draft") {
        const nextGoal = { ...goal, status: transitionGoal("draft", "active"), updatedAt: timestamp };
        await this.repository.saveGoal(nextGoal, {
          event: { ...owner, id: randomId("lighttick_event"), aggregateType: "goal", aggregateId: goal.id,
            eventType: "goal_activated", aggregateVersion: goal.version + 1, payload: {}, occurredAt: timestamp, createdAt: timestamp },
          change: { ...owner, entityType: "goal", entityId: goal.id, entityVersion: goal.version + 1,
            operation: "upsert", snapshot: { status: "active" }, changedAt: timestamp },
        }, goal.version);
      }
      const proposal = stageId ? { ...current.proposal, stage_id: stageId } : current.proposal;
      const active = await this.repository.savePlan({ ...current, proposal, status: "active", updatedAt: timestamp },
        this.write(current, "plan_confirmed", baseVersion + 1, timestamp), baseVersion);
      const tasks: LightTickTaskRow[] = [];
      for (const input of taskInputs) {
        const task: LightTickTaskRow = { ...owner, id: randomId("lighttick_task"), goalId: current.goalId,
          planId: current.id, title: input.title.trim(), status: "pending", priority: input.priority ?? 0,
          estimatedMinutes: input.estimatedMinutes, scheduledFor: input.scheduledFor,
          completionCriteria: input.completionCriteria, guidance: input.guidance,
          version: 1, createdAt: timestamp, updatedAt: timestamp };
        tasks.push(await this.repository.saveTask(task, {
          event: { ...owner, id: randomId("lighttick_event"), aggregateType: "task", aggregateId: task.id,
            eventType: "task_materialized", aggregateVersion: 1, payload: { plan_id: planId }, occurredAt: timestamp, createdAt: timestamp },
          change: { ...owner, entityType: "task", entityId: task.id, entityVersion: 1,
            operation: "upsert", snapshot: { title: task.title, status: task.status }, changedAt: timestamp },
        }));
        for (const [position, title] of (input.steps ?? []).entries()) {
          await this.repository.saveTaskStep({ ...owner, id: randomId("lighttick_step"), taskId: task.id,
            title: title.trim(), position, completed: false, version: 1, createdAt: timestamp, updatedAt: timestamp });
        }
      }
      return { plan: active, tasks };
    });
  }

  private async requireGoal(owner: LightTickOwner, id: string) {
    const goal = await this.repository.getGoal(owner, id);
    if (!goal) throw new ApplicationError(404, "LIGHTTICK_RESOURCE_NOT_FOUND", "Goal was not found.");
    return goal;
  }
  private validateTasks(tasks: ProposedTaskInput[]) {
    tasks.forEach(validateTaskDetails);
    if (!tasks.length || tasks.length > 50 || tasks.some(task => !task.title?.trim() || task.title.trim().length > 200 ||
      !Number.isInteger(task.estimatedMinutes) || task.estimatedMinutes < 1 || task.estimatedMinutes > 1440)) {
      throw new ApplicationError(400, "LIGHTTICK_PLAN_CONSTRAINT_FAILED", "Proposed tasks violate plan constraints.");
    }
  }
  private write(plan: LightTickPlanRow, eventType: string, version: number, timestamp: string) {
    return {
      event: { appId: plan.appId, userId: plan.userId, id: randomId("lighttick_event"), aggregateType: "plan",
        aggregateId: plan.id, eventType, aggregateVersion: version, payload: {}, occurredAt: timestamp, createdAt: timestamp },
      change: { appId: plan.appId, userId: plan.userId, entityType: "plan", entityId: plan.id,
        entityVersion: version, operation: "upsert" as const, snapshot: { status: eventType === "plan_confirmed" ? "active" : "proposed" },
        changedAt: timestamp },
    };
  }
}
