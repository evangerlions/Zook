import type { LightTickOwner } from "../lighttick.types.ts";
import { LEARNING_WORK_LIMITS, type LearningWorkService } from "./learning-work.service.ts";
import type { LearningWork } from "./learning-work.types.ts";
import { learningWorkContextCurrent } from "./learning-work-context.ts";
import { validateScheduleSuggestion } from "./learning-schedule-suggestion.ts";
import { ApplicationError } from "../../../shared/errors.ts";
import { recordConceptResult } from "./concept-ledger.ts";
import { businessDateAt } from "../lighttick-today.service.ts";

export async function finalizeLearningWork(
  service: LearningWorkService,
  work: LearningWork,
  output: LearningWork["output"],
  failure: string | null,
  authorizeOwner: (owner: LightTickOwner) => Promise<void>,
) {
  const { appId, userId } = work;
  const owner = { appId, userId };
  const { native, store } = service;
  const { repository: repo } = native;
  return repo.transaction(owner, async () => {
    const current = await store.get(owner, work.id);
    if (!current || current.status !== "running" || current.fence !== work.fence) return current;
    try {
      await authorizeOwner(owner);
    } catch {
      failure = "LEARNING_CONTEXT_STALE";
    }
    if (current.leaseUntil! <= native.clock().toISOString()) return current;

    // A newer owner transaction may withdraw consent after the network call finished.
    if (!await learningWorkContextCurrent(service, work, true)) {
      failure = "LEARNING_CONTEXT_STALE";
    }
    if (!failure && output && work.kind === "schedule_draft") {
      try {
        await validateScheduleSuggestion(native, work, output);
      } catch (error) {
        if (!(error instanceof ApplicationError)) throw error;
        failure = error.statusCode === 422 ? "LEARNING_OUTPUT_INVALID" : "LEARNING_CONTEXT_STALE";
      }
    }
    const retry = work.kind !== "tutor_turn" && work.kind !== "route_refine" && work.input.model_selection?.mode !== "personal" &&
      (failure === "LEARNING_PROVIDER_UNAVAILABLE" || failure === "LEARNING_TIMEOUT") &&
      current.attempt < LEARNING_WORK_LIMITS.attempts;
    const next: LearningWork = {
      ...current,
      revision: current.revision + 1,
      status: retry ? "queued" : failure ? "failed" : "succeeded",
      fence: null,
      leaseUntil: null,
      output: failure ? null : output,
      errorCode: failure,
      updatedAt: native.clock().toISOString(),
    };
    await store.save(next, current.revision);
    // AINovel 借鉴批次 4：练习判定落账（概念状态机 + 复习阶梯）。业务规则冲突不吞判定
    // 回执、不回滚工作状态（缺一次落账只是少一次练习事件，不产生误判）；基础设施错误
    // 原样抛出，随 finalize 事务一起重试。
    if (next.status === "succeeded" && work.kind === "report_review" && output?.verdict &&
      typeof work.input.lesson_number === "number") {
      try {
        const timezone = (await repo.getProfile(owner))?.timezone ?? "UTC";
        await recordConceptResult(repo, owner, {
          routeId: work.routeId,
          lessonNumber: work.input.lesson_number,
          contentVersion: work.input.content_version,
          design: work.input.lesson_design,
          result: output.verdict,
          assisted: typeof work.input.assisted === "boolean" ? work.input.assisted : null,
          at: native.clock().toISOString(),
          date: businessDateAt(native.clock(), timezone),
        });
      } catch (error) {
        if (!(error instanceof ApplicationError)) throw error;
      }
    }
    return next;
  });
}
