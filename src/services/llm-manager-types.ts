import type { LlmUpstreamIdentityKey, LlmUpstreamTrace, PreparedLlmUpstreamHeaders } from "./llm-upstream-headers.ts";
import type { LlmBalanceSweepTrigger } from "./llm-balance-failure.ts";
import type { OpenRouterRouteConfig } from "../shared/openrouter-route-config.ts";
import type { CommonLlmConfigService } from "./common-llm-config.service.ts";
import type { LlmHealthService } from "./llm-health.service.ts";
import type { LlmMetricsService } from "./llm-metrics.service.ts";
import type { LlmCallObservationRecorder } from "./llm-call-observation.ts";
import type { LlmRouteCircuitBreakerService } from "./llm-route-circuit-breaker.service.ts";
import type { LlmRouteRef } from "./llm-health.service.ts";
import type { LlmPointPricing } from "../shared/types.ts";
import type { LlmCallObservationRecord } from "../infrastructure/database/llm-observability-store.ts";

export type LLMProviderName = string;
export type LLMRole = "system" | "user" | "assistant" | "tool";

export interface LLMMessage {
  role: LLMRole;
  content?: string;
  toolCallId?: string;
  toolCalls?: LLMToolCall[];
  reasoningContent?: string;
}

export interface LlmRoutingIdentity {
  did?: string;
  uid?: string;
}

export interface LLMCompletionRequest {
  /** Internal per-request consumer of the same priced result persisted by Admin. */
  onUsageFinalized?: (record: LlmCallObservationRecord) => Promise<void>;
  requirePointPricing?: boolean;
  sceneKey?: string;
  callPurpose?: "content_safety";
  modelKey: string;
  messages: LLMMessage[];
  temperature?: number;
  maxTokens?: number;
  providerOptions?: Record<string, unknown>;
  usageOwner?: {
    appId: string;
    userId?: string;
  };
  routingIdentity?: LlmRoutingIdentity;
  /** Server-owned trace data, pseudonymized before reaching the HTTP adapter. */
  upstreamTrace?: LlmUpstreamTrace;
  signal?: AbortSignal;
}

export interface LLMCompleteViaStreamOptions {
  firstContentTimeoutMs?: number;
  /**
   * Best-effort, synchronous, non-throwing hook. Throwing here must never break
   * generation, so callers may pass a function that only updates local state.
   */
  onContentDelta?: (delta: string, accumulatedText: string) => void;
}

/**
 * Optional streaming capability. Kept separate from `complete` so existing
 * consumers and test doubles that only implement `complete` stay valid.
 */
export interface LLMStreamingCompletionCapability {
  completeViaStream?(
    request: LLMCompletionRequest,
    options?: LLMCompleteViaStreamOptions,
  ): Promise<LLMCompletionResult>;
}

export interface LLMToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface LLMToolCall {
  id: string;
  name: string;
  input: Record<string, unknown>;
}

export interface LLMUsage {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  /** Cache-read input tokens, already included in promptTokens. Unknown is not zero. */
  cachedInputTokens?: number;
  reasoningTokens?: number;
  contextWindowTokens?: number;
  contextUsedRatio?: number;
  estimated?: boolean;
}

export interface LLMCompletionResult {
  provider: LLMProviderName;
  modelKey: string;
  providerModel: string;
  text: string;
  toolCalls?: LLMToolCall[];
  reasoningText?: string;
  finishReason?: string;
  usage?: LLMUsage;
  providerRequestId?: string;
}

export type LLMStreamEvent = (
  | { type: "reasoning_delta"; text: string }
  | { type: "content_delta"; text: string }
  | { type: "usage"; usage: LLMUsage }
  | {
      type: "tool_call_delta";
      text: string;
      toolCallId?: string;
      toolCallName?: string;
      toolArgumentPath?: string;
    }
  | { type: "tool_call"; toolCall: LLMToolCall }
  | { type: "done"; finishReason?: string }
) & {
  rawEvent?: unknown;
};

export interface ResolvedLLMModel {
  openRouter?: OpenRouterRouteConfig;
  provider: LLMProviderName;
  adapterType?: string;
  upstreamHeaders?: PreparedLlmUpstreamHeaders;
  modelKey: string;
  resolvedModelKey: string;
  providerModel: string;
  pointPricing?: LlmPointPricing;
  providerConfig?: {
    baseUrl: string;
    apiKey: string;
    timeoutMs: number;
  };
}

export interface ResolvedLLMCompletionRequest extends Omit<
  LLMCompletionRequest,
  "modelKey" | "routingIdentity" | "upstreamTrace"
> {
  model: ResolvedLLMModel;
}

export interface LLMProvider {
  complete(request: ResolvedLLMCompletionRequest): Promise<LLMCompletionResult>;
  stream(request: ResolvedLLMCompletionRequest): AsyncIterable<LLMStreamEvent>;
}

export type LLMModelRegistry = Record<
  string,
  {
    provider: LLMProviderName;
    providerModel: string;
  }
>;

export interface LLMManagerOptions {
  commonLlmConfigService?: CommonLlmConfigService;
  upstreamIdentityKey?: LlmUpstreamIdentityKey;
  pointPricingResolver?: (input: {
    appId?: string;
    modelKey: string;
  }) => Promise<LlmPointPricing | undefined>;
  llmHealthService?: LlmHealthService;
  llmMetricsService?: LlmMetricsService;
  llmCallObservationRecorder?: LlmCallObservationRecorder;
  llmRouteCircuitBreaker?: LlmRouteCircuitBreakerService;
  onLlmProviderBalanceFailure?: (trigger: LlmBalanceSweepTrigger) => Promise<void> | void;
  onLlmRouteCircuitConfirmation?: (route: LlmRouteRef) => Promise<void> | void;
  usageRecorder?: (event: {
    appId: string;
    userId: string;
    usage: LLMUsage;
    occurredAt: Date;
  }) => Promise<void> | void;
  usageRecorderErrorHandler?: (event: {
    appId: string;
    userId: string;
    usage: LLMUsage;
    occurredAt: Date;
    error: unknown;
  }) => void;
  random?: () => number;
  now?: () => Date;
}
