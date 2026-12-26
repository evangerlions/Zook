import { guardGeneration } from "./empty-generation-retry.ts";
import { withContextUsage } from "./llm-context-window.ts";
import { LlmCallObservationSession } from "./llm-call-observation.ts";
import { calculateLlmPointMicros } from "./llm-point-pricing.ts";
import { normalizeLlmUsage } from "./llm-usage-normalizer.ts";
import { DEFAULT_LLM_MODEL_REGISTRY } from "./llm-manager-registry.ts";
import { LlmRequestResolver, type ResolvedLlmRequest } from "./llm-request-resolver.ts";
import { isLlmCallerCancelledError } from "./llm-caller-cancellation.ts";
import { llmErrorDiagnosticCode } from "./llm-error-diagnostic-code.ts";
import { isLlmBalanceFailure } from "./llm-balance-failure.ts";
import type {
  LLMCompleteViaStreamOptions,
  LLMCompletionRequest,
  LLMCompletionResult,
  LLMManagerOptions,
  LLMModelRegistry,
  LLMProvider,
  LLMProviderName,
  LlmRoutingIdentity,
  LLMStreamEvent,
  LLMToolCall,
  LLMUsage,
} from "./llm-manager-types.ts";
import {
  ApplicationError,
} from "../shared/errors.ts";
import {
  createUsageEstimateAccumulator,
  estimateCompletionUsage,
  type LLMUsageEstimateAccumulator,
} from "./llm-usage-estimator.ts";

export { DEFAULT_LLM_MODEL_REGISTRY } from "./llm-manager-registry.ts";
export type {
  LLMCompleteViaStreamOptions,
  LLMCompletionRequest,
  LLMCompletionResult,
  LLMManagerOptions,
  LLMMessage,
  LLMModelRegistry,
  LLMProvider,
  LLMProviderName,
  LlmRoutingIdentity,
  LLMRole,
  LLMStreamEvent,
  LLMStreamingCompletionCapability,
  LLMToolCall,
  LLMToolDefinition,
  LLMUsage,
  ResolvedLLMCompletionRequest,
  ResolvedLLMModel,
} from "./llm-manager-types.ts";

/**
 * Progress hooks are advisory: a throwing observer must never fail a paid call
 * that has already started streaming, so errors are swallowed here.
 */
function notifyContentDelta(
  hook: LLMCompleteViaStreamOptions["onContentDelta"],
  delta: string,
  accumulatedText: string,
) {
  if (!hook) return;
  try {
    hook(delta, accumulatedText);
  } catch {
    /* observer failure is not a generation failure */
  }
}

export class LLMManager {
  private readonly requestResolver: LlmRequestResolver;

  constructor(
    private readonly providers: Record<LLMProviderName, LLMProvider>,
    private readonly modelRegistry: LLMModelRegistry = DEFAULT_LLM_MODEL_REGISTRY,
    private readonly options: LLMManagerOptions = {},
  ) {
    this.requestResolver = new LlmRequestResolver({
      providers,
      modelRegistry,
      managerOptions: options,
    });
  }

  async complete(request: LLMCompletionRequest): Promise<LLMCompletionResult> {
    const resolution = await this.requestResolver.resolve(request);
    assertPricingAvailable(resolution);
    const startedAt = this.getNow();
    const observation = this.startObservation(resolution, "non_stream", startedAt);

    try {
      const result = await this.guardedProvider(resolution, request, startedAt, "non_stream").complete(resolution.request);
      const usage = withContextUsage(
        normalizeLlmUsage(result.usage) ?? estimateCompletionUsage(result, resolution.request),
      );
      const completedAt = this.getNow();
      await observation?.finalize({ usage, completedAt, finishReason: result.finishReason });
      await this.recordOwnedUsage(resolution.request, usage, completedAt);
      return {
        ...result,
        usage,
        provider: resolution.request.model.provider,
        modelKey: resolution.request.model.modelKey,
        providerModel: resolution.request.model.providerModel,
      };
    } catch (error) {
      const completedAt = this.getNow();
      if (resolution.request.signal?.aborted || isLlmCallerCancelledError(error)) {
        await observation?.finalize({ outcome: "cancelled", completedAt });
      } else {
        await observation?.finalize({ error, completedAt });
        await this.recordPreFirstChunkFailure(resolution, error, "non_stream");
      }
      throw error;
    }
  }

  async completeViaStream(
    request: LLMCompletionRequest,
    options: LLMCompleteViaStreamOptions = {},
  ): Promise<LLMCompletionResult> {
    const resolution = await this.requestResolver.resolve(request);
    assertPricingAvailable(resolution);
    const startedAt = this.getNow();
    const observation = this.startObservation(resolution, "stream", startedAt);
    let firstByteLatencyMs: number | undefined;
    let usage: LLMUsage | undefined;
    let finishReason: string | undefined;
    let text = "";
    let reasoningText = "";
    let sawDone = false;
    let sawEffectiveChunk = false;
    const toolCalls: LLMToolCall[] = [];
    let usageEstimate = createUsageEstimateAccumulator(resolution.request);
    const iterator = this.guardedProvider(resolution, request, startedAt, "stream", () => {
      usageEstimate = createUsageEstimateAccumulator(resolution.request);
      reasoningText = "";
      text = "";
    })
      .stream(resolution.request)
      [Symbol.asyncIterator]();

    try {
      while (true) {
        const next = await this.nextStreamEvent(iterator, {
          firstContentSeen: firstByteLatencyMs !== undefined,
          firstContentTimeoutMs: options.firstContentTimeoutMs,
        });
        if (next.done) {
          throw new ApplicationError(
            502,
            "LLM_PROVIDER_RESPONSE_INVALID",
            "LLM stream ended before a done event.",
            { reason: "missing_done_event" },
          );
        }

        const event = next.value;
        if (!sawEffectiveChunk && isEffectiveStreamEvent(event)) {
          sawEffectiveChunk = true;
          await this.recordFirstEffectiveChunk(resolution);
        }
        switch (event.type) {
          case "content_delta":
            if (firstByteLatencyMs === undefined) {
              const firstResponseAt = this.getNow();
              firstByteLatencyMs = firstResponseAt.getTime() - startedAt.getTime();
              observation?.markFirstResponse(firstResponseAt);
            }
            text += event.text;
            usageEstimate.addContentDelta(event.text);
            notifyContentDelta(options.onContentDelta, event.text, text);
            break;
          case "reasoning_delta":
            if (firstByteLatencyMs === undefined) {
              const firstResponseAt = this.getNow();
              firstByteLatencyMs = firstResponseAt.getTime() - startedAt.getTime();
              observation?.markFirstResponse(firstResponseAt);
            }
            reasoningText += event.text;
            usageEstimate.addReasoningDelta(event.text);
            break;
          case "tool_call_delta":
            if (firstByteLatencyMs === undefined) {
              const firstResponseAt = this.getNow();
              firstByteLatencyMs = firstResponseAt.getTime() - startedAt.getTime();
              observation?.markFirstResponse(firstResponseAt);
            }
            usageEstimate.addToolCallDelta(event.text);
            break;
          case "tool_call":
            if (firstByteLatencyMs === undefined) {
              const firstResponseAt = this.getNow();
              firstByteLatencyMs = firstResponseAt.getTime() - startedAt.getTime();
              observation?.markFirstResponse(firstResponseAt);
            }
            toolCalls.push(event.toolCall);
            usageEstimate.addFinalToolCall(event.toolCall);
            break;
          case "usage":
            usage = withContextUsage(normalizeLlmUsage(event.usage)) ?? usage;
            break;
          case "done":
            finishReason = event.finishReason;
            sawDone = true;
            break;
          default:
            throw this.invalidStreamEventError(event);
        }

        if (sawDone) {
          break;
        }
      }

      const completedAt = this.getNow();
      usage ??= withContextUsage(
        usageEstimate.toUsageFallback(),
      );
      await observation?.finalize({ usage, completedAt, finishReason });
      await this.recordOwnedUsage(resolution.request, usage, completedAt);
      return {
        provider: resolution.request.model.provider,
        modelKey: resolution.request.model.modelKey,
        providerModel: resolution.request.model.providerModel,
        text,
        ...(toolCalls.length > 0 ? { toolCalls } : {}),
        ...(reasoningText ? { reasoningText } : {}),
        ...(finishReason ? { finishReason } : {}),
        ...(usage ? { usage } : {}),
      };
    } catch (error) {
      void iterator.return?.();
      const completedAt = this.getNow();
      if (
        !sawEffectiveChunk &&
        !resolution.request.signal?.aborted &&
        !isLlmCallerCancelledError(error)
      ) {
        await this.recordPreFirstChunkFailure(resolution, error);
      } else if (!resolution.request.signal?.aborted && !isLlmCallerCancelledError(error)) {
        this.options.llmRouteCircuitBreaker?.logIgnoredFailure(
          resolution.routeRef,
          "failure_after_first_chunk",
          llmErrorDiagnosticCode(error),
        );
      }
      await observation?.finalize({ error, usage, completedAt });
      throw error;
    }
  }

  async *stream(request: LLMCompletionRequest): AsyncIterable<LLMStreamEvent> {
    if (request.signal?.aborted) return;
    const resolution = await this.requestResolver.resolve(request);
    assertPricingAvailable(resolution);
    if (request.signal?.aborted) return;
    const startedAt = this.getNow();
    const observation = this.startObservation(resolution, "stream", startedAt);
    let firstByteLatencyMs: number | undefined;
    let usage: LLMUsage | undefined;
    let sawDone = false;
    let sawEffectiveChunk = false;
    let usageEstimate = createUsageEstimateAccumulator(resolution.request);

    try {
      for await (const event of this.guardedProvider(resolution, request, startedAt, "stream", () => {
        usageEstimate = createUsageEstimateAccumulator(resolution.request);
      }).stream(resolution.request)) {
        if (resolution.request.signal?.aborted) return;
        if (!sawEffectiveChunk && isEffectiveStreamEvent(event)) {
          sawEffectiveChunk = true;
          await this.recordFirstEffectiveChunk(resolution);
        }
        switch (event.type) {
          case "reasoning_delta":
          case "content_delta":
          case "tool_call_delta":
          case "tool_call":
            if (firstByteLatencyMs === undefined) {
              const firstResponseAt = this.getNow();
              firstByteLatencyMs = firstResponseAt.getTime() - startedAt.getTime();
              observation?.markFirstResponse(firstResponseAt);
            }
            this.addUsageEstimateEvent(usageEstimate, event);
            yield event;
            break;
          case "usage":
            {
              const validUsage = withContextUsage(normalizeLlmUsage(event.usage));
              if (validUsage) {
                usage = validUsage;
                yield { ...event, usage };
              }
            }
            break;
          case "done": {
            const completedAt = this.getNow();
            if (!usage) {
              usage = withContextUsage(
                usageEstimate.toUsageFallback(),
              );
              if (usage) {
                yield {
                  type: "usage",
                  usage,
                };
              }
            }
            await observation?.finalize({ usage, completedAt, finishReason: event.finishReason });
            await this.recordOwnedUsage(resolution.request, usage, completedAt);
            sawDone = true;
            yield event;
            break;
          }
          default:
            throw this.invalidStreamEventError(event);
        }
      }

      if (resolution.request.signal?.aborted) return;
      if (!sawDone) {
        throw new ApplicationError(
          502,
          "LLM_PROVIDER_RESPONSE_INVALID",
          "LLM stream ended before a done event.",
          { reason: "missing_done_event" },
        );
      }
    } catch (error) {
      if (
        resolution.request.signal?.aborted ||
        isLlmCallerCancelledError(error)
      ) {
        return;
      }
      const completedAt = this.getNow();
      if (!sawEffectiveChunk) {
        await this.recordPreFirstChunkFailure(resolution, error);
      } else {
        this.options.llmRouteCircuitBreaker?.logIgnoredFailure(
          resolution.routeRef,
          "failure_after_first_chunk",
          llmErrorDiagnosticCode(error),
        );
      }
      await observation?.finalize({ error, usage, completedAt });
      throw error;
    } finally {
      if (observation && !observation.isFinalized) {
        await observation.finalize({ outcome: "cancelled", usage });
      }
    }
  }

  private async nextStreamEvent(
    iterator: AsyncIterator<LLMStreamEvent>,
    options: {
      firstContentSeen: boolean;
      firstContentTimeoutMs?: number;
    },
  ): Promise<IteratorResult<LLMStreamEvent>> {
    if (
      options.firstContentSeen ||
      options.firstContentTimeoutMs === undefined ||
      options.firstContentTimeoutMs <= 0
    ) {
      return iterator.next();
    }

    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        iterator.next(),
        new Promise<IteratorResult<LLMStreamEvent>>((_, reject) => {
          timeout = setTimeout(() => {
            reject(
              new ApplicationError(
                504,
                "LLM_PROVIDER_REQUEST_FAILED",
                "LLM stream did not produce content before the first-byte timeout.",
                {
                  reason: "first_byte_timeout",
                  timeoutMs: options.firstContentTimeoutMs,
                },
              ),
            );
          }, options.firstContentTimeoutMs);
        }),
      ]);
    } finally {
      if (timeout) {
        clearTimeout(timeout);
      }
    }
  }

  private guardedProvider(resolution: ResolvedLlmRequest, request: LLMCompletionRequest,
    startedAt: Date, mode: "stream" | "non_stream", reset?: () => void) {
    const { model } = resolution.request;
    return guardGeneration(this.providers[model.adapterType ?? model.provider], resolution.request,
      request.upstreamTrace?.requestId, async (usage, finishReason) => {
        reset?.();
        const discarded = { ...resolution, request: { ...resolution.request, onUsageFinalized: undefined } };
        await this.startObservation(discarded, mode, startedAt)?.finalize({
          usage, finishReason, completedAt: this.getNow(),
          error: new ApplicationError(502, "LLM_REASONING_EXHAUSTED", "Reasoning consumed output budget."),
        });
      });
  }

  private startObservation(
    resolution: ResolvedLlmRequest,
    responseMode: "stream" | "non_stream",
    startedAt: Date,
  ) {
    const recorder = this.options.llmCallObservationRecorder ??
      this.options.llmMetricsService?.observationRecorder;
    const route = resolution.routeRef;
    const context = {
      onUsageFinalized: resolution.request.onUsageFinalized,
      appId: resolution.request.usageOwner?.appId,
      sceneKey: resolution.request.sceneKey,
      callPurpose: resolution.request.callPurpose,
      routingModelKey: route.modelKey,
      provider: route.provider,
      providerModel: route.providerModel,
      operation: "chat" as const,
      responseMode,
      routingConfigRevision: resolution.routingConfigRevision,
      pointPricing: resolution.request.model.pointPricing,
      startedAt,
      now: this.options.now,
    };
    return recorder?.start(context) ?? (context.onUsageFinalized ? new LlmCallObservationSession(undefined, context) : undefined);
  }

  private addUsageEstimateEvent(
    accumulator: LLMUsageEstimateAccumulator,
    event: LLMStreamEvent,
  ): void {
    switch (event.type) {
      case "content_delta":
        accumulator.addContentDelta(event.text);
        return;
      case "reasoning_delta":
        accumulator.addReasoningDelta(event.text);
        return;
      case "tool_call_delta":
        accumulator.addToolCallDelta(event.text);
        return;
      case "tool_call":
        accumulator.addFinalToolCall(event.toolCall);
        return;
      case "usage":
      case "done":
        return;
      default:
        throw this.invalidStreamEventError(event);
    }
  }

  private async recordOwnedUsage(
    request: Pick<LLMCompletionRequest, "callPurpose" | "usageOwner">,
    usage: LLMUsage | undefined,
    occurredAt: Date,
  ): Promise<void> {
    const owner = request.usageOwner;
    if (request.callPurpose === "content_safety" || !owner?.userId || !usage) {
      return;
    }
    try {
      await this.options.usageRecorder?.({
        appId: owner.appId,
        userId: owner.userId,
        usage,
        occurredAt,
      });
    } catch (error) {
      try {
        this.options.usageRecorderErrorHandler?.({
          appId: owner.appId,
          userId: owner.userId,
          usage,
          occurredAt,
          error,
        });
      } catch {
        // Usage accounting must never break an otherwise successful LLM response.
      }
    }
  }

  private async recordFirstEffectiveChunk(resolution: ResolvedLlmRequest): Promise<void> {
    const circuitBreaker = this.options.llmRouteCircuitBreaker;
    if (!circuitBreaker) return;
    try {
      await circuitBreaker.recordFirstEffectiveChunk(
        resolution.routeRef,
        resolution.circuitBreakerEnabled,
      );
    } catch {
      // Circuit bookkeeping must not alter the user-visible upstream result.
    }
  }

  private async recordPreFirstChunkFailure(
    resolution: ResolvedLlmRequest,
    error: unknown,
    mode: "stream" | "non_stream" = "stream",
  ): Promise<void> {
    const circuitBreaker = this.options.llmRouteCircuitBreaker;
    if (!circuitBreaker) return;
    try {
      const { routeRef, request, circuitBreakerEnabled } = resolution;
      const adapterType = request.model.adapterType ?? routeRef.provider;
      if (circuitBreakerEnabled && isLlmBalanceFailure(routeRef.provider, error, adapterType)) {
        const snapshot = await this.options.commonLlmConfigService?.getRuntimeConfigSnapshot();
        const provider = snapshot?.config.providers.find((item) => item.key === routeRef.provider);
        if (!snapshot?.config.enabled || !snapshot.config.routeCircuitBreaker?.enabled
          || snapshot.revision !== resolution.routingConfigRevision || !provider?.enabled
          || provider.apiKey !== request.model.providerConfig?.apiKey
          || provider.baseUrl !== request.model.providerConfig?.baseUrl) return;
        const opened = await circuitBreaker.openForBalanceFailure(routeRef);
        if (opened || await circuitBreaker.isOpen(routeRef, true)) {
          void Promise.resolve(this.options.onLlmProviderBalanceFailure?.({ route: routeRef, revision: snapshot.revision, providerConfig: provider })).catch((cause: unknown) => {
            circuitBreaker.logDiagnosticFailure(routeRef, "balance_sweep_dispatch_failed", llmErrorDiagnosticCode(cause));
          });
        }
        return;
      }
      if (mode === "non_stream") {
        circuitBreaker.logIgnoredFailure(routeRef, "non_stream_request", llmErrorDiagnosticCode(error));
        return;
      }
      const confirmation = await circuitBreaker.recordPreFirstChunkFailure(
        resolution.routeRef,
        resolution.request.usageOwner?.userId,
        resolution.circuitBreakerEnabled,
        llmErrorDiagnosticCode(error),
      );
      if (confirmation) {
        void Promise.resolve(
          this.options.onLlmRouteCircuitConfirmation?.(confirmation),
        ).catch((error: unknown) => {
          circuitBreaker.logDiagnosticFailure(
            resolution.routeRef,
            "confirmation_dispatch_failed",
            llmErrorDiagnosticCode(error),
          );
        });
      }
    } catch (error) {
      // Circuit bookkeeping must not alter the user-visible upstream failure.
      circuitBreaker.logDiagnosticFailure(
        resolution.routeRef,
        "failure_recording_failed",
        llmErrorDiagnosticCode(error),
      );
    }
  }

  private getNow(): Date {
    return this.options.now?.() ?? new Date();
  }

  private invalidStreamEventError(event: never): ApplicationError {
    const rawEvent = event as { type?: unknown };
    return new ApplicationError(
      502,
      "LLM_PROVIDER_RESPONSE_INVALID",
      "Unsupported LLM stream event type.",
      {
        reason: "unsupported_stream_event",
        eventType: String(rawEvent.type ?? "unknown"),
      },
    );
  }
}

function isEffectiveStreamEvent(event: LLMStreamEvent): boolean {
  switch (event.type) {
    case "content_delta":
    case "reasoning_delta":
      return Boolean(event.text.trim());
    case "tool_call":
      return Boolean(event.toolCall.id && event.toolCall.name);
    case "tool_call_delta":
    case "usage":
    case "done":
      return false;
    default:
      return false;
  }
}

function assertPricingAvailable(resolution: ResolvedLlmRequest): void {
  if (!resolution.request.requirePointPricing) return;
  if (calculateLlmPointMicros({ promptTokens: 0, completionTokens: 0, totalTokens: 0 }, resolution.request.model.pointPricing) === undefined) {
    throw new ApplicationError(503, "AINOVEL_CREDITS_PRICE_UNAVAILABLE", "The selected AI model does not have valid point pricing.");
  }
}
