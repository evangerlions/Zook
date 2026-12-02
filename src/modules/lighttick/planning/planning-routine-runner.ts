import { ApplicationError } from "../../../shared/errors.ts";
import { addDays, startOfWeek } from "../growth/lighttick-growth.service.ts";
import type { LightTickRepository } from "../lighttick.repository.ts";
import { businessDateAt } from "../lighttick-today.service.ts";
import type { LightTickOwner } from "../lighttick.types.ts";
import { materializeRoutineWeek } from "./planning-routine-adjustment.ts";
import { nextRoutineWeek, routinePlanTasks } from "./planning-routine.ts";
import { isWeeklyPlanningCapacityError } from "./weekly-capacity.ts";
import { assertGoalDeadlinePlacement } from "./roadmap-placement.ts";

function reviewable(error: unknown): error is ApplicationError {
  return error instanceof ApplicationError && (isWeeklyPlanningCapacityError(error) ||
    ["LIGHTTICK_PLAN_CONSTRAINT_FAILED", "LIGHTTICK_PLANNED_REST_CONFLICT", "LIGHTTICK_UNAVAILABLE_PLANNING_DAY",
      "LIGHTTICK_ROADMAP_STAGE_WINDOW"].includes(error.code));
}

export class PlanningRoutineRunner {
  constructor(
    private readonly repository: LightTickRepository,
    private readonly isAvailable: () => Promise<boolean>,
    private readonly isActiveOwner: (owner: LightTickOwner) => Promise<boolean>,
    private readonly clock = () => new Date(),
  ) {}

  async runBatch(limit = 64) {
    const result = { scheduled: 0, blocked: 0, failed: 0 };
    if (!await this.isAvailable()) return result;
    const now = this.clock();
    for (const candidate of await this.repository.listDueRoutineSessions(now, limit)) {
      try {
        const outcome = await this.runCandidate(candidate, now);
        if (outcome) result[outcome]++;
      } catch {
        result.failed++;
      }
    }
    return result;
  }

  private async runCandidate(owner: LightTickOwner & { id: string }, now: Date) {
    const repository = this.repository;
    let attempted: { sessionVersion: number; week: string; dates: string[] } | undefined;
    try {
      return await repository.transaction(owner, async () => {
        await repository.lockPlanningOwner(owner);
        const session = await repository.getPlanningSession(owner, owner.id);
        const schedule = session?.routineSchedule;
        if (session?.status !== "confirmed" || !session.horizon || !session.routine ||
            !schedule?.next_week || schedule.paused || !await this.isAvailable()) return;
        const goal = await repository.getGoal(owner, session.goalId);
        const timezone = (await repository.getProfile(owner))?.timezone ?? "UTC";
        const today = businessDateAt(now, timezone);
        const week = [schedule.next_week, startOfWeek(today)].sort().at(-1)!;
        if (week > addDays(today, 3)) return;
        const next_week = nextRoutineWeek(session.horizon, week);
        if (goal?.status !== "active" || !await this.isActiveOwner(owner) || today > session.horizon.ends_on) {
          await repository.savePlanningSession({ ...session, routineSchedule: { ...schedule, paused: true }, updatedAt: now.toISOString() }, session.version);
          return;
        }
        const tasks = routinePlanTasks(session.routine, schedule.templates, session.horizon, week, today);
        attempted = { sessionVersion: session.version, week, dates: tasks.map(task => task.scheduledFor!) };
        if (tasks.length) {
          tasks.forEach(task => assertGoalDeadlinePlacement(goal, task.scheduledFor!));
          await materializeRoutineWeek(repository, session, week, tasks, now);
        }
        await repository.savePlanningSession({ ...session, routineSchedule: { ...schedule, next_week }, updatedAt: now.toISOString() }, session.version);
        return tasks.length ? "scheduled" as const : undefined;
      });
    } catch (error) {
      if (!attempted || !reviewable(error)) throw error;
      const { sessionVersion, week, dates } = attempted;
      const details = error.details as { planned_rest_dates?: string[]; unavailable_dates?: string[] } | undefined;
      const affectedDates = details?.planned_rest_dates ?? details?.unavailable_dates ?? dates;
      return repository.transaction(owner, async () => {
        await repository.lockPlanningOwner(owner);
        const session = await repository.getPlanningSession(owner, owner.id);
        if (!session?.horizon || !session.routineSchedule || session.version !== sessionVersion) return;
        const schedule = session.routineSchedule;
        await repository.savePlanningSession({ ...session, updatedAt: now.toISOString(), routineSchedule: {
          ...schedule, next_week: nextRoutineWeek(session.horizon, week),
          blocked_weeks: [...schedule.blocked_weeks, { starts_on: week, code: error.code, dates: affectedDates }],
        } }, session.version);
        return "blocked" as const;
      });
    }
  }
}
