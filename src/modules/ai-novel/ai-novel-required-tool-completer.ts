import { reasoningExhausted } from "../../services/empty-generation.ts";
import type { LlmUpstreamTrace } from "../../services/llm-upstream-headers.ts";
import { ApplicationError } from "../../shared/errors.ts";
import type {
  LLMCompletionResult,
  LLMManager,
  LLMMessage,
  LLMUsage,
  LlmRoutingIdentity,
  LLMToolCall,
} from "../../services/llm-manager.ts";
import {
  AI_NOVEL_CONTEXT_MAX_TOKENS,
  compactAiNovelContext,
  latestUserMessageIndex,
} from "./ai-novel-context-compaction.ts";

const STREAMED_COMPLETION_FIRST_CONTENT_TIMEOUT_MS = 20_000;
const REQUIRED_TOOL_STREAM_ATTEMPTS = 2;

export async function completeRequiredToolViaStream(
  llmManager: LLMManager,
  input: {
    sceneRouteKey: string;
    modelKey: string;
    messages: LLMMessage[];
    temperature: number | undefined;
    maxTokens: number;
    maxContextTokens?: number;
    providerOptions?: Record<string, unknown>;
    messagesAlreadyCompacted?: boolean;
    onContextCompacted?: () => void;
    usageOwner?: { appId: string; userId: string };
    routingIdentity?: LlmRoutingIdentity;
    upstreamTrace?: LlmUpstreamTrace;
    forcedToolName: string;
    onUsageFinalized?: import("../../services/llm-manager-types.ts").LLMCompletionRequest["onUsageFinalized"];
    requirePointPricing?: boolean;
  },
): Promise<LLMCompletionResult> {
  let messages = input.messages;
  let maxTokens = input.maxTokens;
  let attempts = 0;
  let lastResult: LLMCompletionResult | undefined;
  let aggregatedUsage: LLMUsage | undefined;
  let usageComplete = true;
  let protectedRoundStartIndex: number | undefined;

  for (let attempt = 1; attempt <= REQUIRED_TOOL_STREAM_ATTEMPTS; attempt += 1) {
    let providerMessages: LLMMessage[];
    if (attempt === 1 && input.messagesAlreadyCompacted) {
      providerMessages = messages;
    } else {
      const compaction = compactAiNovelContext({
        messages,
        providerOptions: input.providerOptions,
        maxTokens: input.maxTokens,
        maxContextTokens: input.maxContextTokens,
        ...(protectedRoundStartIndex === undefined
          ? {}
          : { latestRoundStartIndex: protectedRoundStartIndex }),
      });
      // Spend only spare context on the retry, without evicting extra history.
      if (attempt > 1) {
        if (!compaction.withinBudget) break;
        const spare = (input.maxContextTokens ?? AI_NOVEL_CONTEXT_MAX_TOKENS) - compaction.estimatedRequestTokens;
        maxTokens = Math.min(maxTokens, input.maxTokens + spare);
      }
      providerMessages = compaction.messages;
      if (compaction.didCompact) input.onContextCompacted?.();
    }
    if (protectedRoundStartIndex === undefined) {
      const latestIndex = latestUserMessageIndex(providerMessages);
      if (latestIndex >= 0) protectedRoundStartIndex = latestIndex;
    }
    attempts = attempt;
    const result = await llmManager.completeViaStream(
      {
        sceneKey: input.sceneRouteKey,
        modelKey: input.modelKey,
        onUsageFinalized: input.onUsageFinalized,
        requirePointPricing: input.requirePointPricing,
        messages: providerMessages,
        temperature: input.temperature,
        maxTokens,
        ...(input.providerOptions ? { providerOptions: input.providerOptions } : {}),
        ...(input.usageOwner ? { usageOwner: input.usageOwner } : {}),
        ...(input.upstreamTrace ? { upstreamTrace: input.upstreamTrace } : {}),
        ...(input.routingIdentity
          ? { routingIdentity: input.routingIdentity }
          : {}),
      },
      { firstContentTimeoutMs: STREAMED_COMPLETION_FIRST_CONTENT_TIMEOUT_MS },
    );
    lastResult = result;
    if (!result.usage) {
      usageComplete = false;
    } else {
      if (result.usage.estimated) usageComplete = false;
      aggregatedUsage = mergeUsage(aggregatedUsage, result.usage);
    }
    if (findToolCall(result, input.forcedToolName)) {
      return {
        ...result,
        ...(aggregatedUsage
          ? { usage: usageComplete ? aggregatedUsage : { ...aggregatedUsage, estimated: true } }
          : {}),
      };
    }

    // Only the pre-existing missing-tool retry can spend extra output tokens.
    if (!result.text.trim() && !result.toolCalls?.length &&
        reasoningExhausted(input.maxTokens, result.usage, result.finishReason)) {
      maxTokens = Math.ceil(input.maxTokens * 1.5);
    }
    messages = [
      ...providerMessages,
      // Some providers report reasoning usage without returning reasoning text.
      ...(result.text.trim() || result.reasoningText?.trim() ? [{
        role: "assistant" as const,
        content: result.text,
        ...(result.reasoningText ? { reasoningContent: result.reasoningText } : {}),
      }] : []),
      {
        role: "user",
        content: buildRequiredToolRetryMessage(input.forcedToolName),
      },
    ];
  }

  throw new ApplicationError(
    502,
    "AI_UPSTREAM_RESPONSE_INVALID",
    `Upstream model did not return required tool call: ${input.forcedToolName}.`,
    {
      sceneRouteKey: input.sceneRouteKey,
      requiredToolName: input.forcedToolName,
      attempts,
      finishReason: lastResult?.finishReason,
      ...(aggregatedUsage
        ? {
            conversationUsage: usageComplete
              ? aggregatedUsage
              : { ...aggregatedUsage, estimated: true },
          }
        : {}),
    },
  );
}

function mergeUsage(current: LLMUsage | undefined, next: LLMUsage): LLMUsage {
  if (!current) return { ...next };
  return {
    promptTokens: current.promptTokens + next.promptTokens,
    completionTokens: current.completionTokens + next.completionTokens,
    totalTokens: current.totalTokens + next.totalTokens,
    ...(current.estimated || next.estimated ? { estimated: true } : {}),
    ...(current.cachedInputTokens !== undefined && next.cachedInputTokens !== undefined
      ? { cachedInputTokens: current.cachedInputTokens + next.cachedInputTokens } : {}),
    ...(current.reasoningTokens !== undefined && next.reasoningTokens !== undefined
      ? { reasoningTokens: current.reasoningTokens + next.reasoningTokens }
      : {}),
  };
}

export function resolvePromptAssemblyCompletionText(
  forcedToolName: string | undefined,
  result: LLMCompletionResult,
): string {
  if (!forcedToolName) {
    return result.text;
  }
  const toolCall = findToolCall(result, forcedToolName);
  if (!toolCall) {
    throw new ApplicationError(
      502,
      "AI_UPSTREAM_RESPONSE_INVALID",
      `Upstream model did not return required tool call: ${forcedToolName}.`,
      {
        requiredToolName: forcedToolName,
        finishReason: result.finishReason,
      },
    );
  }
  return JSON.stringify(toolCall.input ?? {});
}

function findToolCall(
  result: Pick<LLMCompletionResult, "toolCalls">,
  toolName: string,
): LLMToolCall | undefined {
  return result.toolCalls?.find((toolCall) => toolCall.name === toolName);
}

function buildRequiredToolRetryMessage(toolName: string): string {
  return [
    `The previous assistant turn did not call ${toolName}.`,
    `You must now call ${toolName} exactly once with the required structured arguments.`,
    "Do not answer with plain text or markdown.",
  ].join(" ");
}
