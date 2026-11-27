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
  const step = importBookStep(sceneKey, context);
  if (step === "summarize_cold_batch" || step === "generate_cold_snapshot" ||
      step === "read_recent_checkpoint_groups") {
    throw new ApplicationError(413, "AI_CONTEXT_TOO_LONG", "The import step exceeds the server context budget.");
  }
}
