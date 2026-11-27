import type { VersionedAppConfigService } from "../../services/versioned-app-config.service.ts";
import { ZOOK_CONTEXT_WINDOW_TOKENS } from "../../services/llm-context-window.ts";
import { ApplicationError } from "../../shared/errors.ts";
import { AI_NOVEL_APP_ID } from "./ai-novel-constants.ts";

const DELIVERY_CONFIG_KEY = "admin.delivery_config";
export const DEFAULT_IMPORT_PARALLEL_BATCHES = 4;
const DEFAULT_IMPORT_CONTEXT_BUDGET_TOKENS = Math.floor(ZOOK_CONTEXT_WINDOW_TOKENS * 0.75);

export async function readAiNovelImportContextBudget(
  service: Pick<VersionedAppConfigService, "getValue">,
): Promise<number> {
  const rawConfig = await service.getValue(AI_NOVEL_APP_ID, DELIVERY_CONFIG_KEY);
  const value = rawConfig === undefined ? undefined : readConfiguredBudget(rawConfig);
  if (value === undefined) return DEFAULT_IMPORT_CONTEXT_BUDGET_TOKENS;
  if (!isValidBudget(value)) {
    throw new ApplicationError(503, "AI_UPSTREAM_CONFIG_INVALID", "Invalid AINovel import context budget.");
  }
  return value;
}

export async function readAiNovelImportParallelBatches(
  service: Pick<VersionedAppConfigService, "getValue">,
): Promise<number> {
  const rawConfig = await service.getValue(AI_NOVEL_APP_ID, DELIVERY_CONFIG_KEY);
  const value = rawConfig === undefined ? undefined : readImportBookConfig(rawConfig)?.maxParallelBatches;
  if (value === undefined) return DEFAULT_IMPORT_PARALLEL_BATCHES;
  if (!isValidBudget(value)) {
    throw new ApplicationError(503, "AI_UPSTREAM_CONFIG_INVALID", "Invalid AINovel import parallel limit.");
  }
  return value;
}

export function validateAiNovelImportContextConfig(appId: string, rawConfig: string): void {
  if (appId !== AI_NOVEL_APP_ID) return;
  const importBook = readImportBookConfig(rawConfig);
  const value = importBook?.serverContextBudgetTokens;
  if (value !== undefined && !isValidBudget(value)) {
    throw new ApplicationError(400, "ADMIN_CONFIG_INVALID_JSON",
      "importBook.serverContextBudgetTokens must be a positive safe integer.");
  }
  const parallelBatches = importBook?.maxParallelBatches;
  if (parallelBatches !== undefined && !isValidBudget(parallelBatches)) {
    throw new ApplicationError(400, "ADMIN_CONFIG_INVALID_JSON",
      "importBook.maxParallelBatches must be a positive safe integer.");
  }
}

function readConfiguredBudget(rawConfig: string): unknown {
  return readImportBookConfig(rawConfig)?.serverContextBudgetTokens;
}

function readImportBookConfig(rawConfig: string) {
  const config = JSON.parse(rawConfig) as {
    importBook?: { serverContextBudgetTokens?: unknown; maxParallelBatches?: unknown };
  } | null;
  return config?.importBook;
}

function isValidBudget(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}
