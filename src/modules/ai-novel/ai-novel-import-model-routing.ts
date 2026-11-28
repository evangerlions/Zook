import { ApplicationError } from "../../shared/errors.ts";

function importBookStep(sceneKey: string, context: unknown): unknown {
  if (sceneKey !== "import_book_agent" || !context || typeof context !== "object") {
    return undefined;
  }
  return (context as { stepName?: unknown }).stepName;
}

export function isAiNovelColdBatch(sceneKey: string, context: unknown): boolean {
  return importBookStep(sceneKey, context) === "summarize_cold_batch";
}

export function isAiNovelFinalHotStep(sceneKey: string, context: unknown): boolean {
  return importBookStep(sceneKey, context) === "read_final_hot_batch";
}

export function preservesAiNovelImportHistory(sceneKey: string, context: unknown): boolean {
  const step = importBookStep(sceneKey, context);
  if (step === "summarize_cold_batch" || step === "generate_cold_snapshot" ||
      step === "read_recent_checkpoint_groups") return true;
  if (step !== "read_final_hot_batch") return false;
  const { suppliedTools } = context as { suppliedTools?: unknown };
  return Array.isArray(suppliedTools) && suppliedTools.includes("submit_hot_handoff") &&
    !suppliedTools.includes("read_imported_chapter_batch");
}

export function resolveAiNovelColdBatchModelKey(
  sceneKey: string, context: unknown,
): string | undefined {
  return isAiNovelColdBatch(sceneKey, context)
    ? "deepseek-v4-flash"
    : undefined;
}

export function assertAiNovelImportStepFits(
  sceneKey: string, context: unknown, withinBudget: boolean,
): void {
  if (withinBudget) return;
  if (preservesAiNovelImportHistory(sceneKey, context)) {
    throw new ApplicationError(413, "AI_CONTEXT_TOO_LONG", "The import step exceeds the server context budget.");
  }
}
