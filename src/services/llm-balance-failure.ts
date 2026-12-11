import { isLlmPlanQuotaError } from "./llm-plan-quota-error.ts";
import type { LlmRouteRef } from "./llm-health.service.ts";
import { ApplicationError } from "../shared/errors.ts";

/** Classify only structured, provider-specific credit errors, never message text. */
export function isLlmBalanceFailure(provider: string, error: unknown, adapterType = provider): boolean {
  if (!(error instanceof ApplicationError)) return false;
  if (!error.details || typeof error.details !== "object") return false;
  const details = error.details as Record<string, unknown>;
  if (details.provider && details.provider !== provider && details.provider !== adapterType) return false;
  if (adapterType === "bai") return details.errorCode === "insufficient_user_quota";
  if (isLlmPlanQuotaError(adapterType, details.statusCode, details.errorCode)) return true;
  // Explicit credits source only. Request-budget and unknown reasons stay generic.
  return adapterType === "openrouter" && details.limitSource === "openrouter_credits"
    && details.creditReason === undefined
    && (details.statusCode === 402 || details.errorCode === 402 || details.errorCode === "402");
}

export interface LlmBalanceSweepTrigger {
  route: LlmRouteRef;
  revision: number;
  providerConfig: { apiKey: string; baseUrl: string };
}
