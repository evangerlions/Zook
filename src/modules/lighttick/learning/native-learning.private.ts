import type { NativeLearningService } from "./native-learning.service.ts";
import type { LightTickOwner } from "../lighttick.types.ts";
import type { NativePrivateState } from "./native-learning.types.ts";
import { randomUUID } from "node:crypto";
import { COMPLETION_UNDO_WINDOW_MS } from "../lighttick-task.service.ts";
import {
  integer,
  keys,
  text,
  version,
  answers,
  fail,
  privateData,
} from "./native-learning.validation.ts";
export class NativePrivateLearning {
  constructor(private readonly learning: NativeLearningService) {}
  private empty(
    owner: LightTickOwner,
    id: string,
    v: string,
    moduleId: string | null,
  ): NativePrivateState {
    return {
      ...owner,
      lessonId: id,
      moduleId,
      contentVersion: v,
      revision: 1,
      draftVersion: v,
      notesRevision: 0,
      positionRevision: 0,
      completionRevision: 0,
      notes: "",
      answers: [],
      position: 0,
      completed: false,
      completedAt: null,
      updatedAt: this.learning.clock().toISOString(),
    };
  }
  async privateState(owner: LightTickOwner, id: string, v: string) {
    version(v);
    return this.learning.repository.transaction(owner, async () => {
      const a = await this.learning.requireActive(owner);
      if (!a.privateEnabled) fail(403, "Private learning consent is required.");
      const { lesson } = await this.learning.publication(owner, id, v);
      const state =
        (await this.learning.repository.getNativePrivateState(owner, id, v)) ??
        this.empty(owner, id, v, lesson.moduleId ?? null);
      return state;
    });
  }
  async canUndoCompletion(owner: LightTickOwner, id: string, v: string) {
    if (!this.learning.enabled || (await this.learning.publication(owner, id)).publication.contentVersion !== v) return false;
    // Linked Action V2 workspaces can consume this completion independently.
    return !(this.learning.completionSink && await this.learning.repository.learningRoutes.getRouteLessonLinkByLessonId(owner, id));
  }
  private async hasLaterCourseWork(owner: LightTickOwner, id: string, since: string, pairedTaskId?: string) {
    const routes = this.learning.repository.learningRoutes;
    const link = await routes.getRouteLessonLinkByLessonId(owner, id);
    if (!link) return false;
    const route = await routes.getLearningRoute(owner, link.routeId);
    if (route?.status !== "active") return true;
    const tasks = await this.learning.repository.listTasks(owner);
    return tasks.some(task => task.id !== pairedTaskId && (task.lessonSource?.route_id === link.routeId ||
      task.learningTarget?.plan_id === link.routeId) && (task.startedAt ?? task.completedAt ?? "") >= since);
  }
  async privateCommand(
    owner: LightTickOwner,
    id: string,
    b: Record<string, unknown>,
    key: string,
    authorize?: () => Promise<void>,
    compat = false,
    pairedTaskId?: string,
  ) {
    const v = version(b.content_version),
      action = text(b.action, 20, true);
    if (!["save", "complete", "position", "undo_complete"].includes(action))
      fail(422, "Unknown private learning action.");
    const fields = compat
      ? [
          "id",
          "content_version",
          "revision",
          "action",
          "notes",
          "answers",
          "position",
          ...(action === "undo_complete" ? ["completion_key", "completion_base_revision"] : []),
        ]
      : [
          "content_version",
          "base_revision",
          "action",
          ...(action === "save"
            ? ["notes", "answers", "draft_version"]
            : action === "position"
              ? ["position"]
              : action === "undo_complete"
                ? ["completion_key"]
                : []),
        ];
    keys(b, fields);
    const body = compat
      ? {
          id: key,
          content_version: v,
          revision: integer(b.revision, 1, 2147483647),
          action,
          notes: text(b.notes, 10000),
          answers: answers(b.answers),
          position: integer(b.position, 0, 100000),
          ...(action === "undo_complete" ? {
            completion_key: text(b.completion_key, 128, true),
            completion_base_revision: integer(b.completion_base_revision, 1, 2147483647),
          } : {}),
        }
      : { ...b, ...(pairedTaskId ? { paired_task_id: pairedTaskId } : {}) };
    return this.learning.command(
      owner,
      key,
      "private:" + action,
      id,
      body,
      async () => {
        const published = await this.learning.publication(owner, id);
        if (compat && published.publication.contentVersion !== v)
          fail(
            409,
            "Published content changed; compare the old-version input before retrying.",
          );
        const current = await this.privateState(owner, id, v),
          component =
            action === "save"
              ? "notes"
              : action === "position"
                ? "position"
                : "completion",
          base = integer(compat ? (action === "undo_complete" ? b.completion_base_revision : b.revision) : b.base_revision, 0, 2147483647),
          actual = compat && action !== "undo_complete"
            ? current.revision
            : component === "notes"
              ? current.notesRevision
              : component === "position"
                ? current.positionRevision
                : current.completionRevision;
        if (base !== actual)
          fail(409, "Private state changed; keep the local and cloud copies.");
        if (action === "undo_complete") {
          const originalKey = text(b.completion_key, 128, true);
          const original = await this.learning.repository.getOperation(owner, (compat ? "learning-compat:" : "learning:") + originalKey);
          const receipt = original?.resultPayload as { content_version?: string; completion_revision?: number; completion_undo_expires_at?: string } | undefined;
          const storedTask = (original?.requestPayload as { paired_task_id?: string } | undefined)?.paired_task_id;
          const until = Date.parse(receipt?.completion_undo_expires_at ?? "");
          if (original?.action !== "private:complete" || original.entityId !== id || receipt?.content_version !== v ||
              storedTask !== pairedTaskId || !current.completed || receipt?.completion_revision !== actual ||
              !(this.learning.clock().getTime() < until) || !(await this.canUndoCompletion(owner, id, v)) ||
              await this.hasLaterCourseWork(owner, id, original.createdAt, pairedTaskId)) {
            fail(409, "This lesson completion can no longer be undone. Refresh the lesson to see its current state.");
          }
        }
        if (
          !(await this.learning.repository.getNativePrivateState(owner, id, v))
        ) {
          await this.learning.repository.saveNativePrivateState(current, 0);
          await this.learning.repository.appendLearningHistory({
            ...owner,
            id: randomUUID(),
            lessonId: id,
            contentVersion: v,
            component: "initial",
            revision: 1,
            state: current,
            createdAt: current.updatedAt,
          });
        }
        const now = this.learning.clock().toISOString();
        const next = {
          ...current,
          revision: current.revision + 1,
          updatedAt: now,
        };
        if (action === "save") {
          next.notes = text(b.notes, 10000);
          if (!compat && b.draft_version !== undefined) {
            const anchor = version(b.draft_version);
            if (anchor !== v && anchor !== (current.draftVersion ?? v))
              fail(409, "Review the current draft anchor before changing it.");
            next.draftVersion = anchor;
          }
          next.answers = answers(b.answers);
          next.notesRevision++;
        } else if (action === "position") {
          next.position = integer(b.position, 0, 100000);
          next.positionRevision++;
        } else {
          next.completed = action === "complete";
          next.completedAt = next.completed ? (current.completedAt ?? now) : null;
          next.completionRevision++;
        }
        await this.learning.repository.saveNativePrivateState(
          next,
          current.revision,
        );
        await this.learning.repository.appendLearningHistory({
          ...owner,
          id: randomUUID(),
          lessonId: id,
          contentVersion: v,
          component,
          revision: next.revision,
          state: next,
          createdAt: now,
        });
        const data = privateData(next);
        if (action !== "complete" || current.completed || !(await this.canUndoCompletion(owner, id, v))) return data;
        return {
          ...data,
          completion_undo_expires_at: new Date(Date.parse(now) + COMPLETION_UNDO_WINDOW_MS).toISOString(),
          ...(!pairedTaskId ? { completion_undo_key: key } : {}),
        };
      },
      authorize,
      compat,
    );
  }
}
