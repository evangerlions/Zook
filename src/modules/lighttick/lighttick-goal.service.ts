import type { LightTickGoalCursor, LightTickRepository } from "./lighttick.repository.ts";
import type { LightTickGoalRow, LightTickOwner, LightTickReviewCadencePreference } from "./lighttick.types.ts";
import type { LightTickGoalStatus } from "./lighttick-state-machines.ts";
import { transitionGoal } from "./lighttick-state-machines.ts";
import { ApplicationError } from "../../shared/errors.ts";
import { randomId, sha256 } from "../../shared/utils.ts";
import { assertWeeklyPlanningCapacity } from "./planning/weekly-capacity.ts";
import { GOAL_ROADMAP_KEY } from "./planning/goal-roadmap.ts";
import { GOAL_SUBJECTS_KEY } from "./planning/goal-subjects.ts";

import { assertManagedGoalFieldsUnchanged } from './goal-context/confirmed-conditions.ts';

export interface LightTickGoalInput {
  title: string; description?: string; targetDate?: string; constraints: Record<string, unknown>;
  reviewCadence?: LightTickReviewCadencePreference;
}

export interface LightTickGoalLifecycleOptions {
  reason?: string; expectedResumeAt?: string; keepLightTasks?: boolean;
  notificationPolicy?: "suppress" | "light_only";
  resumeMode?: "original_pace" | "recovery_mode" | "adjust_goal";
}

function invalidGoalCursor(): never {
  throw new ApplicationError(400, "REQ_FIELD_INVALID", "Invalid goal cursor.");
}

function goalCursorPosition(cursor: string, scope: string): LightTickGoalCursor {
  if (typeof cursor !== "string" || cursor.length > 512 || !/^[A-Za-z0-9_-]+$/.test(cursor)) invalidGoalCursor();
  let parsed: Partial<LightTickGoalCursor & { scope: string }> | null;
  try {
    parsed = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
  } catch {
    invalidGoalCursor();
  }
  if (!parsed || parsed.scope !== scope || typeof parsed.id !== "string" ||
      !/^[A-Za-z0-9][A-Za-z0-9_-]{7,127}$/.test(parsed.id) ||
      typeof parsed.createdAt !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/.test(parsed.createdAt)) {
    invalidGoalCursor();
  }
  const date = new Date(parsed.createdAt);
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, -1) !== parsed.createdAt.slice(0, -4)) invalidGoalCursor();
  return { createdAt: parsed.createdAt, id: parsed.id };
}

export class LightTickGoalService {
  constructor(private readonly repository: LightTickRepository, private readonly clock = () => new Date()) {}

  async list(owner: LightTickOwner) { return await this.repository.listGoals(owner); }

  async listPage(owner: LightTickOwner, query: { cursor?: string; limit?: string }) {
    if (query.cursor === undefined && query.limit === undefined) {
      return { goals: await this.list(owner), next_cursor: null };
    }
    const limit = query.limit === undefined ? 20 : Number(query.limit);
    if (query.limit !== undefined && (typeof query.limit !== "string" || !/^\d+$/.test(query.limit) ||
        !Number.isInteger(limit) || limit < 1 || limit > 100)) {
      throw new ApplicationError(400, "REQ_FIELD_INVALID", "Goal limit must be an integer from 1 to 100.");
    }
    const scope = sha256(JSON.stringify(["goals", owner.appId, owner.userId]));
    const after = query.cursor === undefined ? undefined : goalCursorPosition(query.cursor, scope);
    const rows = await this.repository.listGoalPage(owner, limit + 1, after);
    const next = rows.length > limit ? rows[limit - 1] : undefined;
    return {
      goals: rows.slice(0, limit).map(row => row.goal),
      next_cursor: next ? Buffer.from(JSON.stringify({
        scope, id: next.goal.id, createdAt: next.cursorCreatedAt,
      })).toString("base64url") : null,
    };
  }

  async get(owner: LightTickOwner, id: string): Promise<LightTickGoalRow> {
    const goal = await this.repository.getGoal(owner, id);
    if (!goal) throw new ApplicationError(404, "LIGHTTICK_RESOURCE_NOT_FOUND", "Goal was not found.");
    return goal;
  }
  async create(owner: LightTickOwner, input: LightTickGoalInput): Promise<LightTickGoalRow> {
    assertManagedGoalFieldsUnchanged({}, input.constraints);
    const timestamp = this.clock().toISOString(); const title = this.validateTitle(input.title);
    const row: LightTickGoalRow = { ...owner, id: randomId("lighttick_goal"), title,
      description: input.description?.trim() || undefined, targetDate: input.targetDate,
      constraints: structuredClone(input.constraints),
      reviewCadence: input.reviewCadence ? structuredClone(input.reviewCadence) : undefined,
      status: "draft", version: 1, createdAt: timestamp, updatedAt: timestamp };
    return await this.repository.saveGoal(row, this.write(row, "goal_created", 1, timestamp));
  }
  async update(owner: LightTickOwner, id: string, baseVersion: number, patch: Partial<LightTickGoalInput>): Promise<LightTickGoalRow> {
    const current = await this.get(owner, id); const timestamp = this.clock().toISOString();
    if (patch.constraints !== undefined) assertManagedGoalFieldsUnchanged(current.constraints, patch.constraints);
    const constraints = patch.constraints === undefined ? current.constraints : {
      ...structuredClone(patch.constraints),
      ...(Object.hasOwn(current.constraints, GOAL_ROADMAP_KEY) ? { [GOAL_ROADMAP_KEY]: current.constraints[GOAL_ROADMAP_KEY] } : {}),
      ...(Object.hasOwn(current.constraints, GOAL_SUBJECTS_KEY) ? { [GOAL_SUBJECTS_KEY]: current.constraints[GOAL_SUBJECTS_KEY] } : {}),
    };
    const next = { ...current, title: patch.title === undefined ? current.title : this.validateTitle(patch.title),
      description: patch.description === undefined ? current.description : patch.description.trim() || undefined,
      targetDate: patch.targetDate === undefined ? current.targetDate : patch.targetDate,
      constraints,
      reviewCadence: patch.reviewCadence === undefined ? current.reviewCadence : structuredClone(patch.reviewCadence),
      updatedAt: timestamp };
    return await this.repository.saveGoal(next, this.write(next, "goal_updated", baseVersion + 1, timestamp), baseVersion);
  }
  async transition(owner: LightTickOwner, id: string, baseVersion: number,
    action: "pause" | "resume" | "complete" | "archive", options: LightTickGoalLifecycleOptions = {}): Promise<LightTickGoalRow> {
    return this.repository.transaction(owner, async () => {
    await this.repository.lockPlanningOwner(owner);
    const current = await this.get(owner, id); const timestamp = this.clock().toISOString();
    if (current.version !== baseVersion) throw new ApplicationError(409, "LIGHTTICK_VERSION_CONFLICT", "Goal changed; review it again.");
    if (action === "resume" && options.resumeMode !== "adjust_goal") {
      const manual = (await this.repository.listPlans(owner, id)).some(p => ["manual_native", "local_adoption"].includes(p.source));
      const outstanding = (await this.repository.listTasks(owner)).some(t => t.goalId === id && ["pending", "in_progress"].includes(t.status));
      if (manual && outstanding) throw new ApplicationError(409, "LIGHTTICK_PLAN_CONSTRAINT_FAILED", "Review remaining tasks and confirm a new arrangement before resuming.");
    }
    if (options.notificationPolicy !== undefined && !["suppress", "light_only"].includes(options.notificationPolicy))
      throw new ApplicationError(400, "REQ_FIELD_INVALID", "Notification policy is invalid.");
    if (options.resumeMode !== undefined && !["original_pace", "recovery_mode", "adjust_goal"].includes(options.resumeMode))
      throw new ApplicationError(400, "REQ_FIELD_INVALID", "Resume mode is invalid.");
    if (action === "resume" && options.resumeMode === "adjust_goal") return current;
    const targets: Record<typeof action, LightTickGoalStatus> = {
      pause: "paused", resume: options.resumeMode === "recovery_mode" ? "recovering" : "active",
      complete: "completed", archive: "archived",
    };
    const status = transitionGoal(current.status as LightTickGoalStatus, targets[action]);
    if (action === "resume")
      await assertWeeklyPlanningCapacity(this.repository, owner, [], { resumingGoalId: current.id, now: new Date(timestamp) });
    if (options.expectedResumeAt && Number.isNaN(Date.parse(options.expectedResumeAt)))
      throw new ApplicationError(400, "REQ_FIELD_INVALID", "Expected resume time is invalid.");
    const next: LightTickGoalRow = { ...current, status,
      constraints: action === "complete" || action === "archive" ? {...current.constraints,closure_outcome:action === "complete" || current.status === "completed" || current.constraints.closure_outcome === "achieved" ? "achieved" : "ended_without_achievement"} : current.constraints,
      pauseMetadata: action === "pause" ? { reason: options.reason?.trim() || "unspecified", pausedAt: timestamp,
        expectedResumeAt: options.expectedResumeAt, keepLightTasks: options.keepLightTasks === true,
        notificationPolicy: options.notificationPolicy ?? "suppress" } : current.pauseMetadata,
      recoveryStartedAt: action === "resume" && options.resumeMode === "recovery_mode" ? timestamp : current.recoveryStartedAt,
      updatedAt: timestamp };
    return await this.repository.saveGoal(next,
      this.write(next, action === "resume" && status === "recovering" ? "goal_recovery_started" : `goal_${action}d`,
        baseVersion + 1, timestamp), baseVersion);
    });
  }
  private validateTitle(value: string): string {
    const title = value.trim();
    if (!title || title.length > 200) throw new ApplicationError(400, "REQ_INVALID_BODY", "Goal title is invalid.");
    return title;
  }
  private write(goal: LightTickGoalRow, eventType: string, version: number, timestamp: string) {
    return {
      event: { ...goal, id: randomId("lighttick_event"), aggregateType: "goal", aggregateId: goal.id,
        eventType, aggregateVersion: version, payload: { status: goal.status }, occurredAt: timestamp, createdAt: timestamp },
      change: { appId: goal.appId, userId: goal.userId, entityType: "goal", entityId: goal.id,
        entityVersion: version, operation: "upsert" as const,
        snapshot: { id: goal.id, title: goal.title, status: goal.status, pause_metadata: goal.pauseMetadata,
          recovery_started_at: goal.recoveryStartedAt, review_cadence: goal.reviewCadence, version }, changedAt: timestamp },
    };
  }
}
