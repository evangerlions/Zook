import { ApplicationError } from "../../../shared/errors.ts";
import { sha256 } from "../../../shared/utils.ts";
import { assertScheduledCapacity } from "../goal-context/confirmed-conditions.ts";
import type { LightTickRepository } from "../lighttick.repository.ts";
import type { LightTickOwner } from "../lighttick.types.ts";
import { taskScheduledDate, todayDateAt } from "../lighttick-today.service.ts";
import { taskRemainingEstimate } from "../lighttick-task-progress.ts";
import { dateOnly } from "../manual/manual-planning.types.ts";
import { canonical } from "./planning-context.ts";
import { assertReviewedTaskMoveDate, isReviewableTaskMove, saveReviewedTaskMove } from "./reviewed-task-move.ts";
import { assertWeeklyPlanningCapacity } from "./weekly-capacity.ts";

const stale = () => new ApplicationError(409, "LIGHTTICK_VERSION_CONFLICT", "The selected arrangements changed. Preview again.");
const invalid = () => new ApplicationError(400, "REQ_FIELD_INVALID", "Choose each action, its version, and a different date.");
const unavailable = () => new ApplicationError(409, "LIGHTTICK_STATE_TRANSITION_INVALID", "Only upcoming arrangements in an active confirmed plan can be changed.");

function validVersion(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function reviewInput(raw: Record<string, unknown>, confirming: boolean) {
  const { base_plan_version, moves, preview_revision } = raw;
  const keys = ["base_plan_version", "moves", ...(confirming ? ["preview_revision"] : [])];
  if (Object.keys(raw).some(key => !keys.includes(key)) || !validVersion(base_plan_version) ||
    !Array.isArray(moves) || !moves.length || moves.length > 50 ||
    confirming && (typeof preview_revision !== "string" || !/^[a-f0-9]{64}$/.test(preview_revision))) throw invalid();
  const selected = moves.map(value => {
    if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).length !== 3) throw invalid();
    const { task_id, base_version, target_date } = value as Record<string, unknown>;
    if (typeof task_id !== "string" || !/^[a-zA-Z0-9_-]{1,128}$/.test(task_id) ||
      !validVersion(base_version) || !dateOnly(target_date)) throw invalid();
    return { task_id, base_version, target_date };
  }).sort((left, right) => left.task_id.localeCompare(right.task_id));
  if (new Set(selected.map(item => item.task_id)).size !== selected.length) throw invalid();
  return { base_plan_version, selected };
}

export class ConfirmedPlanReschedule {
  constructor(private readonly repository: LightTickRepository, private readonly clock = () => new Date()) {}

  async read(owner: LightTickOwner, id: string) {
    const { view } = await this.inspect(owner, id, this.clock());
    return view;
  }

  async preview(owner: LightTickOwner, id: string, raw: Record<string, unknown>) {
    const input = reviewInput(raw, false);
    return this.repository.transaction(owner, async () => {
      await this.repository.lockPlanningOwner(owner);
      return (await this.review(owner, id, input, this.clock())).preview;
    });
  }

  async confirm(owner: LightTickOwner, id: string, raw: Record<string, unknown>) {
    const input = reviewInput(raw, true);
    return this.repository.transaction(owner, async () => {
      await this.repository.lockPlanningOwner(owner);
      const now = this.clock();
      const { changes, preview } = await this.review(owner, id, input, now);
      if (raw.preview_revision !== preview.preview_revision) throw stale();
      const moved_tasks = [];
      for (const { task, date } of changes) {
        const saved = await saveReviewedTaskMove(this.repository, task, date, now.toISOString(), "confirmed_plan_review");
        moved_tasks.push({ task_id: saved.id, version: saved.version, scheduled_date: date });
      }
      return { plan_id: id, moved_tasks };
    });
  }

  private async inspect(owner: LightTickOwner, id: string, now: Date) {
    const plan = await this.repository.getPlan(owner, id);
    const goal = plan && await this.repository.getGoal(owner, plan.goalId);
    if (!plan || !goal) throw new ApplicationError(404, "LIGHTTICK_RESOURCE_NOT_FOUND", "Plan was not found.");
    if (plan.status !== "active" || goal.status !== "active") throw unavailable();
    const { timezone, businessDate } = todayDateAt(now, (await this.repository.getProfile(owner))?.timezone ?? "UTC");
    const periodStart = plan.periodStart.slice(0, 10);
    const minimum_date = businessDate > periodStart ? businessDate : periodStart;
    const maximum_date = plan.periodEnd.slice(0, 10);
    const allTasks = await this.repository.listTasks(owner);
    const candidates = minimum_date > maximum_date ? [] : allTasks.flatMap(task => {
      const date = taskScheduledDate(task, timezone);
      if (task.planId !== plan.id || task.goalId !== goal.id || !date || !isReviewableTaskMove(task, plan, goal)) return [];
      return [{ task, item: { task_id: task.id, version: task.version, title: task.title, from_date: date,
        estimated_minutes: taskRemainingEstimate(task) ?? null } }];
    }).sort((left, right) => left.item.from_date.localeCompare(right.item.from_date) || left.task.id.localeCompare(right.task.id));
    return { plan, goal, allTasks, candidates, timezone, businessDate,
      view: { plan_id: id, plan_version: plan.version, minimum_date, maximum_date, tasks: candidates.map(item => item.item) } };
  }

  private async review(owner: LightTickOwner, id: string, input: ReturnType<typeof reviewInput>, now: Date) {
    const current = await this.inspect(owner, id, now);
    const { plan, goal, candidates, allTasks, timezone, businessDate } = current;
    if (input.base_plan_version !== plan.version) throw stale();
    const byId = new Map(candidates.map(row => [row.task.id, row]));
    const changes = input.selected.map(move => {
      const row = byId.get(move.task_id);
      if (!row || row.task.version !== move.base_version) throw stale();
      if (row.item.from_date === move.target_date) throw invalid();
      assertReviewedTaskMoveDate(goal, plan, move.target_date, businessDate);
      return { ...row, date: move.target_date };
    });
    const replacing = new Set(changes.map(({ task }) => task.id));
    const additions = changes.map(({ task, item, date }) => ({
      id: task.id, planId: plan.id, goalId: goal.id, scheduledFor: date, estimatedMinutes: item.estimated_minutes,
    }));
    assertScheduledCapacity(goal, additions, allTasks, replacing, timezone);
    await assertWeeklyPlanningCapacity(this.repository, owner, additions, { existing: allTasks, replacing, timezone, now });
    const moves = changes.map(({ item, date }) => ({ ...item, to_date: date }));
    const preview_revision = sha256(canonical({ owner, id, plan_version: plan.version, goal_version: goal.version, businessDate, timezone, moves }));
    return { changes, preview: { plan_id: id, plan_version: plan.version, moves, preview_revision } };
  }
}
