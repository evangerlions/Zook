import { dateOnly } from "../manual/manual-planning.types.ts";
import type { LightTickGoalRow, LightTickOwner } from "../lighttick.types.ts";
import { randomId } from "../../../shared/utils.ts";
import type { LightTickRepository } from "../lighttick.repository.ts";
import { GoalRoadmapService, readGoalRoadmap, roadmapStageDefinition, type StageDefinition } from "./goal-roadmap.ts";
import { planningError } from "./planning-context.ts";

const dayMilliseconds = 86_400_000;

export interface PlanningHorizon {
  starts_on: string;
  ends_on: string;
  weekly_available_minutes: number;
}

function monthBoundary(start: string, months: number) {
  const [year, month, day] = start.split("-").map(Number);
  const first = new Date(start + "T00:00:00.000Z");
  first.setUTCDate(1);
  first.setUTCFullYear(year, month - 1 + months);
  const last = new Date(first);
  last.setUTCMonth(last.getUTCMonth() + 1, 0);
  const anniversaryExists = day <= last.getUTCDate();
  first.setUTCDate(Math.min(day, last.getUTCDate()));
  return { date: first.toISOString().slice(0, 10), anniversaryExists };
}

export function horizonEnd(start: string, months: number) {
  const boundary = monthBoundary(start, months);
  if (boundary.date.startsWith("+")) return "9999-12-31";
  return boundary.anniversaryExists
    ? new Date(Date.parse(boundary.date) - dayMilliseconds).toISOString().slice(0, 10)
    : boundary.date;
}

export function horizonFocusDates(horizon: PlanningHorizon): string[] {
  const starts = [horizon.starts_on];
  for (let months = 1; months < 12; months++) {
    const next = Date.parse(horizonEnd(horizon.starts_on, months)) + dayMilliseconds;
    if (next > Date.parse(horizon.ends_on)) break;
    starts.push(new Date(next).toISOString().slice(0, 10));
  }
  return starts;
}

export function readPlanningHorizon(input: unknown): PlanningHorizon {
  const invalid = () => planningError(400, "REQ_FIELD_INVALID", "Choose a planning range of at most 12 months and a positive weekly time budget.");
  if (!input || typeof input !== "object" || Array.isArray(input)) return invalid();
  const { starts_on, ends_on, weekly_available_minutes } = input as Record<string, unknown>;
  if (Object.keys(input).length !== 3 || !dateOnly(starts_on) || !dateOnly(ends_on) ||
      starts_on.startsWith("0000") || ends_on < starts_on || ends_on > horizonEnd(starts_on, 12) ||
      typeof weekly_available_minutes !== "number" || !Number.isInteger(weekly_available_minutes) ||
      weekly_available_minutes < 1 || weekly_available_minutes > 10080) return invalid();
  return { starts_on, ends_on, weekly_available_minutes };
}

export function horizonExecutionEnd(horizon: PlanningHorizon) {
  const lastExecutionDay = Date.parse(horizon.starts_on) + 6 * dayMilliseconds;
  return Date.parse(horizon.ends_on) <= lastExecutionDay
    ? horizon.ends_on : new Date(lastExecutionDay).toISOString().slice(0, 10);
}

export function assertHorizonDates(horizon: PlanningHorizon, businessDate: string, goal: LightTickGoalRow) {
  if (horizon.starts_on < businessDate)
    planningError(422, "LIGHTTICK_PLAN_CONSTRAINT_FAILED", "Choose a start date on or after the current business day.");
  const deadline = goal.targetDate?.slice(0, 10);
  if (dateOnly(deadline) && horizon.ends_on > deadline)
    planningError(422, "LIGHTTICK_ROADMAP_STAGE_WINDOW", "The planning range extends beyond the goal deadline.");
}

export async function saveHorizonStages(
  repository: LightTickRepository,
  clock: () => Date,
  owner: LightTickOwner,
  goal: LightTickGoalRow,
  stages: Omit<StageDefinition, "id">[],
) {
  const roadmap = readGoalRoadmap(goal);
  const definitions = roadmap.stages.map(roadmapStageDefinition);
  const stageIds: string[] = [];
  for (const proposed of stages) {
    const existing = definitions.find(stage => stage.title === proposed.title &&
        stage.outcome_criteria === proposed.outcome_criteria &&
        stage.starts_on === proposed.starts_on && stage.ends_on === proposed.ends_on);
    if (existing) {
      stageIds.push(existing.id);
      continue;
    }
    if (definitions.some(stage => stage.starts_on && stage.ends_on && proposed.starts_on && proposed.ends_on &&
        stage.starts_on <= proposed.ends_on && proposed.starts_on <= stage.ends_on))
      planningError(409, "LIGHTTICK_VERSION_CONFLICT", "This route overlaps an existing stage. Use the existing stage or revise the proposed dates.");
    const id = randomId("stage");
    definitions.push({ ...proposed, id });
    stageIds.push(id);
  }
  if (definitions.length > roadmap.stages.length) {
    definitions.sort((left, right) => (left.starts_on ?? "9999").localeCompare(right.starts_on ?? "9999"));
    await new GoalRoadmapService(repository, clock).update(owner, goal.id, { base_version: roadmap.version, stages: definitions });
  }
  return stageIds;
}
