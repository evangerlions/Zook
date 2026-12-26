import type { LLMCompletionRequest, LLMUsage, ResolvedLLMModel } from "./llm-manager-types.ts";
import { notifyEmptyGeneration } from "./empty-generation-alert.ts";

export function reasoningExhausted(limit?: number, usage?: LLMUsage, finish?: string): boolean {
  if (!usage || usage.estimated || !usage.reasoningTokens || !usage.completionTokens) return false;
  const limited = finish === "length" || finish === "max_tokens" ||
    (!finish && !!limit && usage.completionTokens >= limit);
  return limited && usage.reasoningTokens >= usage.completionTokens * 0.95;
}

export function warnEmptyGeneration(request: LLMCompletionRequest, model: ResolvedLLMModel,
  usage?: LLMUsage, finish?: string): void {
  if (!request.sceneKey || request.callPurpose || request.signal?.aborted ||
      (request.usageOwner && request.usageOwner.appId !== "ai_novel") ||
      !reasoningExhausted(request.maxTokens, usage, finish)) return;
  notifyEmptyGeneration({
    sceneKey: request.sceneKey, requestId: request.upstreamTrace?.requestId,
    model: model.providerModel, provider: model.provider, reasoningTokens: usage!.reasoningTokens!,
  });
}
