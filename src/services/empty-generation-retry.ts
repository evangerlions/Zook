import type { LLMProvider, LLMStreamEvent, LLMUsage, ResolvedLLMCompletionRequest as Request } from "./llm-manager-types.ts";
import { ApplicationError } from "../shared/errors.ts";
import { notifyEmptyGeneration } from "./empty-generation-alert.ts";
import { isLlmCallerCancelledError } from "./llm-caller-cancellation.ts";

function exhausted(request: Request, usage?: LLMUsage, finish?: string) {
  if (!usage || usage.estimated || !usage.reasoningTokens || !usage.completionTokens) return false;
  const limited = finish === "length" || finish === "max_tokens" ||
    (!finish && request.maxTokens && usage.completionTokens >= request.maxTokens);
  return limited && usage.reasoningTokens >= usage.completionTokens * 0.95;
}

function withoutThinking(request: Request): Request {
  const options = { ...request.providerOptions };
  for (const key of ["reasoning", "thinking", "reasoning_effort", "thinking_budget", "enable_thinking"]) {
    delete options[key];
  }
  const adapter = request.model.adapterType ?? request.model.provider;
  if (adapter === "openrouter") options.reasoning = { enabled: false };
  else if (adapter.startsWith("volcengine")) options.thinking = { type: "disabled" };
  else options.enable_thinking = false;
  return { ...request, providerOptions: options };
}

function emptyError() {
  return new ApplicationError(502, "LLM_PROVIDER_RESPONSE_INVALID", "Empty generation after reasoning exhaustion.", {
    reason: "reasoning_exhausted",
  });
}

export function guardGeneration(provider: LLMProvider, request: Request, requestId: string | undefined,
  record: (usage: LLMUsage, finishReason?: string) => Promise<void>): LLMProvider {
  const sceneKey = request.sceneKey;
  if (!sceneKey || request.callPurpose || (request.usageOwner && request.usageOwner.appId !== "ai_novel")) return provider;
  const report = (usage: LLMUsage, recovered: boolean) => {
    if (!request.signal?.aborted) notifyEmptyGeneration({
      sceneKey, requestId, model: request.model.providerModel, provider: request.model.provider,
      reasoningTokens: usage.reasoningTokens ?? 0, recovered,
    });
  };
  return {
    async complete(input) {
      const result = await provider.complete(input);
      if (input.signal?.aborted || result.text.trim() || result.toolCalls?.length ||
          !result.usage || !exhausted(input, result.usage, result.finishReason)) return result;
      await record(result.usage, result.finishReason);
      input.signal?.throwIfAborted();
      try {
        const retry = await provider.complete(withoutThinking(input));
        if (!retry.text.trim() && !retry.toolCalls?.length) throw emptyError();
        report(result.usage, true);
        return retry;
      } catch (error) {
        if (!isLlmCallerCancelledError(error)) report(result.usage, false);
        throw error;
      }
    },
    async *stream(input) {
      let first: LLMUsage | undefined;
      try {
        for (const attempt of [0, 1]) {
          let output = false;
          let pending: Extract<LLMStreamEvent, { type: "usage" }> | undefined;
          for await (const event of provider.stream(attempt ? withoutThinking(input) : input)) {
            if (input.signal?.aborted) return;
            if (event.type === "tool_call" || event.type === "tool_call_delta" ||
                (event.type === "content_delta" && event.text.trim())) output = true;
            // Hold only pre-content usage so discarded attempts never reach billing.
            if (event.type === "usage" && !output) { pending = event; continue; }
            if (event.type === "done") {
              if (first && !output) throw emptyError();
              if (!output && pending && exhausted(input, pending.usage, event.finishReason)) {
                first = pending.usage;
                await record(first, event.finishReason);
                break;
              }
              if (first) report(first, true);
              if (pending) yield pending;
              yield event;
              return;
            }
            if (output && pending) { yield pending; pending = undefined; }
            yield event;
          }
          if (!first) return;
          if (input.signal?.aborted) return;
          if (attempt) throw emptyError();
        }
      } catch (error) {
        if (first && !isLlmCallerCancelledError(error)) report(first, false);
        throw error;
      }
    },
  };
}
