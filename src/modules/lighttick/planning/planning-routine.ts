import { addDays, startOfWeek } from "../growth/lighttick-growth.service.ts";
import type { ProposedTaskInput } from "../lighttick-plan.service.ts";
import { taskDetailsFromOutput } from "../lighttick-task-details.ts";
import { planningError } from "./planning-context.ts";
import type { PlanningHorizon } from "./planning-horizon.ts";

export interface RoutineRule {
  weekdays: number[];
  session_minutes: number;
}

export interface RoutineTemplate {
  weekday: number;
  title: string;
  steps: string[];
  completion_criteria: string;
}

export interface RoutineSchedule {
  templates: RoutineTemplate[];
  next_week: string | null;
  paused: boolean;
  blocked_weeks: { starts_on: string; code: string; dates?: string[] }[];
}

export function readRoutineRule(input: unknown): RoutineRule {
  const invalid = () => planningError(400, "REQ_FIELD_INVALID", "Choose distinct training days and a positive duration per session.");
  if (!input || typeof input !== "object" || Array.isArray(input) || Object.keys(input).length !== 2) return invalid();
  const { weekdays, session_minutes } = input as Record<string, unknown>;
  if (!Array.isArray(weekdays) || weekdays.length < 1 || weekdays.length > 7 ||
      weekdays.some(day => !Number.isInteger(day) || day < 1 || day > 7) ||
      new Set(weekdays).size !== weekdays.length ||
      typeof session_minutes !== "number" || !Number.isInteger(session_minutes) ||
      session_minutes < 1 || session_minutes > 1440) return invalid();
  return { weekdays: [...weekdays].sort((a, b) => a - b), session_minutes };
}

export function firstRoutineWeekEnd(horizon: PlanningHorizon) {
  return [addDays(startOfWeek(horizon.starts_on), 6), horizon.ends_on].sort()[0]!;
}

export function routineDates(rule: RoutineRule, horizon: PlanningHorizon, week: string, earliest = horizon.starts_on) {
  return rule.weekdays.flatMap(weekday => {
    const date = addDays(week, weekday - 1);
    return date >= horizon.starts_on && date >= earliest && date <= horizon.ends_on ? [{ date, weekday }] : [];
  });
}

export const ROUTINE_TEMPLATE_SCHEMA = {
  type: "object", additionalProperties: false, required: ["routine_templates"],
  properties: {
    routine_templates: {
      type: "array", minItems: 1, maxItems: 7,
      items: {
        type: "object", additionalProperties: false, required: ["weekday", "title", "steps", "completion_criteria"],
        properties: {
          weekday: { type: "integer", minimum: 1, maximum: 7 },
          title: { type: "string", minLength: 1, maxLength: 200 },
          steps: { type: "array", minItems: 1, maxItems: 12, items: { type: "string", minLength: 1, maxLength: 1000 } },
          completion_criteria: { type: "string", minLength: 1, maxLength: 1000 },
        },
      },
    },
  },
};

export function readRoutineTemplates(input: unknown, rule: RoutineRule): RoutineTemplate[] {
  const invalid = () => planningError(422, "LIGHTTICK_PLAN_CONSTRAINT_FAILED", "Provide one actionable template for each selected day.");
  if (!Array.isArray(input) || input.length !== rule.weekdays.length) return invalid();
  const templates = new Map<number, RoutineTemplate>();
  for (const raw of input) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw) || Object.keys(raw).length !== 4) return invalid();
    const { weekday, title, steps, completion_criteria } = raw;
    if (!rule.weekdays.includes(weekday) || templates.has(weekday) ||
        typeof title !== "string" || !title.trim() || title.length > 200 ||
        typeof completion_criteria !== "string" || !completion_criteria.trim() ||
        !Array.isArray(steps) || !steps.length) return invalid();
    taskDetailsFromOutput({ steps, completion_criteria });
    templates.set(weekday, { weekday, title: title.trim(), steps: steps.map(step => step.trim()), completion_criteria: completion_criteria.trim() });
  }
  return rule.weekdays.map(day => templates.get(day)!);
}

export function routineTaskOutput(rule: RoutineRule, templates: RoutineTemplate[], horizon: PlanningHorizon, week: string, earliest?: string) {
  return routineDates(rule, horizon, week, earliest).map(({ weekday, date }) => {
    const { title, steps, completion_criteria } = templates.find(template => template.weekday === weekday)!;
    return { title, steps, completion_criteria, scheduled_for: date, estimated_minutes: rule.session_minutes };
  });
}

export function routinePlanTasks(
  rule: RoutineRule, templates: RoutineTemplate[], horizon: PlanningHorizon, week: string, earliest: string,
): ProposedTaskInput[] {
  return routineTaskOutput(rule, templates, horizon, week, earliest).map(task => ({
    title: task.title,
    scheduledFor: task.scheduled_for,
    estimatedMinutes: task.estimated_minutes,
    ...taskDetailsFromOutput(task),
  }));
}

export function nextRoutineWeek(horizon: PlanningHorizon, week: string) {
  const next = addDays(week, 7);
  return next <= horizon.ends_on ? next : null;
}
