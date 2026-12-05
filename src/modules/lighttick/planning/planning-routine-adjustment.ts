import { addDays } from "../growth/lighttick-growth.service.ts";
import { LightTickPlanService, type ProposedTaskInput } from "../lighttick-plan.service.ts";
import type { LightTickRepository } from "../lighttick.repository.ts";
import { businessDateAt } from "../lighttick-today.service.ts";
import type { LightTickGoalRow } from "../lighttick.types.ts";
import { dateOnly } from "../manual/manual-planning.types.ts";
import { planningError } from "./planning-context.ts";
import { assertGoalDeadlinePlacement } from "./roadmap-placement.ts";
import { readRoutineRule, readRoutineTemplates, routinePlanTasks } from "./planning-routine.ts";
import { readPlanningHorizon } from "./planning-horizon.ts";
import type { PlanningSession } from "./planning.types.ts";

export async function materializeRoutineWeek(
  repository: LightTickRepository, session: PlanningSession, week: string, tasks: ProposedTaskInput[], now: Date,
) {
  const plans = new LightTickPlanService(repository, () => now);
  const plan = await plans.createProposed(session, {
    goalId: session.goalId, source: "routine:" + session.id, granularity: "week",
    periodStart: [week, session.horizon!.starts_on].sort().at(-1)!,
    periodEnd: [addDays(week, 6), session.horizon!.ends_on].sort()[0]!,
    tasks, metadata: { routine_session_id: session.id, routine_week: week },
  });
  await plans.confirm(session, plan.id, plan.version);
}

/** Uses the planning session command transaction and its versioned receipt. */
export async function editConfirmedRoutine(
  repository: LightTickRepository, session: PlanningSession, goal: LightTickGoalRow,
  input: Record<string, unknown>, clock: () => Date,
): Promise<PlanningSession> {
  const { horizon, routine, routineSchedule: schedule } = session;
  if (session.status !== "confirmed" || !horizon || !routine || !schedule)
    return planningError(409, "LIGHTTICK_STATE_TRANSITION_INVALID", "Confirm a recurring schedule before editing it.");
  const { paused, rule, templates, weekly_available_minutes, review_week, replacement_dates } = input;
  if (review_week !== undefined) {
    if (paused !== undefined || rule !== undefined || templates !== undefined || weekly_available_minutes !== undefined ||
      !dateOnly(review_week) || !schedule.blocked_weeks.some(week => week.starts_on === review_week) || goal.status !== "active")
      return planningError(409, "LIGHTTICK_VERSION_CONFLICT", "Review an unresolved week on an active goal.");
    const now = clock();
    const timezone = (await repository.getProfile(session))?.timezone ?? "UTC";
    const today = businessDateAt(now, timezone);
    const end = [addDays(review_week, 6), horizon.ends_on].sort()[0]!;
    const original = routinePlanTasks(routine, schedule.templates, horizon, review_week, today);
    if (!original.length || today > end)
      return planningError(422, "LIGHTTICK_PLAN_CONSTRAINT_FAILED", "Only upcoming opportunities in this week can be rescheduled.");
    let tasks = original;
    if (replacement_dates !== undefined) {
      if (!Array.isArray(replacement_dates) || replacement_dates.length !== original.length ||
          new Set(replacement_dates).size !== original.length || replacement_dates.some(date =>
            !dateOnly(date) || date < today || date < review_week || date < horizon.starts_on || date > end))
        return planningError(422, "LIGHTTICK_PLAN_CONSTRAINT_FAILED", "Choose distinct future dates within the reviewed week.");
      tasks = original.map((task, index) => ({ ...task, scheduledFor: replacement_dates[index] }));
    }
    tasks.forEach(task => assertGoalDeadlinePlacement(goal, task.scheduledFor!));
    await materializeRoutineWeek(repository, session, review_week, tasks, now);
    return { ...session, routineSchedule: { ...schedule, blocked_weeks: schedule.blocked_weeks.filter(week => week.starts_on !== review_week) } };
  }

  if (replacement_dates !== undefined || paused !== undefined && typeof paused !== "boolean" ||
      rule === undefined && templates === undefined && paused === undefined && weekly_available_minutes === undefined)
    return planningError(400, "REQ_FIELD_INVALID", "Choose a pause state or an updated schedule.");
  if (paused === false && goal.status !== "active")
    return planningError(409, "LIGHTTICK_STATE_TRANSITION_INVALID", "Resume the goal before resuming its schedule.");
  const updatedHorizon = weekly_available_minutes === undefined ? horizon : readPlanningHorizon({ ...horizon, weekly_available_minutes });
  const updatedRule = rule === undefined ? routine : readRoutineRule(rule);
  const updatedTemplates = readRoutineTemplates(templates ?? schedule.templates, updatedRule);
  if (updatedRule.weekdays.length * updatedRule.session_minutes > updatedHorizon.weekly_available_minutes)
    return planningError(422, "LIGHTTICK_PLAN_CONSTRAINT_FAILED", "The adjusted schedule exceeds the weekly time budget.");
  return { ...session, horizon: updatedHorizon, routine: updatedRule, routineSchedule: {
    ...schedule, templates: updatedTemplates, paused: typeof paused === "boolean" ? paused : schedule.paused,
  } };
}
