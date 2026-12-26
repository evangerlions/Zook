import { buildLlmUpstreamWireHeaders } from "./llm-upstream-headers.ts";
import type { ResolvedLLMModel } from "./llm-manager-types.ts";
import { resolveLowReasoningOptions } from "./llm-low-reasoning.ts";
import { parseBailianCompletionToolCalls } from "./bailian-openai-compatible-tool-calls.ts";
import { ApplicationError } from "../shared/errors.ts";
import { executeCancellableEmbedding } from "./embedding-cancellation.ts";
import type {
  EmbeddingProvider,
  EmbeddingResult,
  ResolvedEmbeddingRequest,
} from "./embedding-manager.ts";
import type {
  LLMCompletionResult,
  LLMProvider,
  LLMStreamEvent,
  ResolvedLLMCompletionRequest,
} from "./llm-manager.ts";
import { parseBailianOpenAICompatibleStream } from "./bailian-openai-compatible-stream.ts";
import { BailianOpenAICompatibleLocalLogger } from "./bailian-openai-compatible-logging.ts";
import {
  parseOpenAICompatibleChatUsage,
  parseOpenAICompatibleEmbeddingUsage,
} from "./openai-compatible-usage.ts";
import {
  DEFAULT_BAILIAN_API_KEY,
  DEFAULT_BAILIAN_BASE_URL,
  ZOOK_LOG_BODY_MODE_OPTION,
  type BailianOpenAICompatibleProviderOptions,
  type OpenAICompatibleEmbeddingPayload,
  type OpenAICompatibleResponsePayload,
} from "./bailian-openai-compatible-types.ts";
import {
  isAbortError,
  isRecord,
  normalizeBaseUrl,
  readReasoningDetailsText,
  readOptionalNonBlankString,
  readOptionalString,
  resolveStreamTimeouts,
  shouldIncludeDeepSeekReasoningPlaceholder,
  throwEmbeddingRequestFailed,
  throwProviderRequestFailed,
  throwProviderResponseInvalid,
} from "./bailian-openai-compatible-utils.ts";
import { LlmCallerCancellationScope } from "./llm-caller-cancellation.ts";
import { suppressProviderError } from "./llm-suppressed-provider-error.ts";
import {
  buildUpstreamDiagnosticHeader,
  createLlmUpstreamRequestDiagnostics,
} from "./llm-upstream-request-diagnostics.ts";

export type { BailianOpenAICompatibleProviderOptions } from "./bailian-openai-compatible-types.ts";

export class BailianOpenAICompatibleProvider
  implements LLMProvider, EmbeddingProvider
{
  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly providerName: string;
  private readonly fetchImplementation: typeof fetch;
  private readonly diagnostics?: BailianOpenAICompatibleProviderOptions["diagnostics"];
  private readonly usageLogger: BailianOpenAICompatibleProviderOptions["logger"];

  constructor(options: BailianOpenAICompatibleProviderOptions = {}) {
    this.providerName = options.providerName ?? "bailian";
    this.usageLogger = options.logger;
    this.baseUrl = normalizeBaseUrl(
      options.baseUrl ??
        process.env.BAILIAN_BASE_URL ??
        DEFAULT_BAILIAN_BASE_URL,
    );
    this.apiKey =
      options.apiKey ?? process.env.BAILIAN_API_KEY ?? DEFAULT_BAILIAN_API_KEY;
    this.fetchImplementation = options.fetchImplementation ?? globalThis.fetch;
    this.diagnostics = options.diagnostics;

    if (!this.fetchImplementation) {
      throw new Error("fetch is not available in the current runtime.");
    }
  }

  async complete(
    request: ResolvedLLMCompletionRequest,
  ): Promise<LLMCompletionResult> {
    try {
      return await this.completeChat(request);
    } catch (error) {
      request.signal?.throwIfAborted();
      if (request.providerOptions?.[ZOOK_LOG_BODY_MODE_OPTION] !== "suppress") throw error;
      throw suppressProviderError(error, this.providerName);
    }
  }

  private async completeChat(
    request: ResolvedLLMCompletionRequest,
  ): Promise<LLMCompletionResult> {
    const localLogger = new BailianOpenAICompatibleLocalLogger(request.providerOptions?.[ZOOK_LOG_BODY_MODE_OPTION] === "suppress" ? undefined : this.usageLogger, request.model.provider);
    const requestBody = this.buildChatRequestBody(request);
    const localLogModel = this.getLocalLogModel(request);
    localLogger.chatRequest({
      mode: "complete",
      url: this.buildChatUrl(
        request.model.providerConfig?.baseUrl ?? this.baseUrl,
      ),
      ...localLogModel,
      providerModel: request.model.providerModel,
      body: requestBody,
      redactBody: this.shouldRedactProviderLog(request.providerOptions),
    });
    const response = await this.execute(
      this.buildChatUrl(request.model.providerConfig?.baseUrl ?? this.baseUrl),
      this.buildCompletionRequestInit(
        request.model.providerConfig?.apiKey ?? this.apiKey,
        request.model.providerConfig?.timeoutMs ?? 0,
        requestBody,
        request.model,
        request.signal,
      ),
    );
    const payload = await this.readJsonPayload(response, !response.ok);

    if (!response.ok || payload.error) {
      localLogger.chatErrorResponse({
        mode: "complete",
        ...localLogModel,
        providerModel: request.model.providerModel,
        statusCode: response.status,
        payload,
      });
      throwProviderRequestFailed(response.status, payload, this.providerName);
    }
    localLogger.chatResponse({
      mode: "complete",
      ...localLogModel,
      providerModel: request.model.providerModel,
      payload,
    });

    const choice = payload.choices?.[0];
    if (!choice?.message) {
      throwProviderResponseInvalid(
        "Completion response does not contain a message choice.",
        undefined,
        this.providerName,
      );
    }

    const text = readOptionalString(choice.message.content);
    const toolCalls = parseBailianCompletionToolCalls(
      choice.message.tool_calls,
      request.model.modelKey,
      this.providerName,
    );
    if (text === undefined && toolCalls.length === 0) {
      throwProviderResponseInvalid(
        "Completion response message content or tool calls are missing.",
        undefined,
        this.providerName,
      );
    }

    return {
      provider: request.model.provider,
      modelKey: request.model.modelKey,
      providerModel: request.model.providerModel,
      text: text ?? "",
      ...(toolCalls.length > 0 ? { toolCalls } : {}),
      reasoningText:
        readOptionalString(choice.message.reasoning) ??
        readOptionalString(choice.message.reasoning_content) ??
        readReasoningDetailsText(choice.message.reasoning_details),
      finishReason: readOptionalString(choice.finish_reason),
      usage: parseOpenAICompatibleChatUsage(payload.usage, this.providerName, this.usageLogger),
      providerRequestId:
        readOptionalString(payload.id) ??
        readOptionalNonBlankString(response.headers.get("x-generation-id")),
    };
  }

  async embed(request: ResolvedEmbeddingRequest): Promise<EmbeddingResult> {
    return executeCancellableEmbedding(request.signal,
      request.model.providerConfig?.timeoutMs ?? 0,
      (signal) => this.executeEmbedding(request, signal));
  }

  private async executeEmbedding(request: ResolvedEmbeddingRequest, signal: AbortSignal): Promise<EmbeddingResult> {
    const response = await this.execute(
      this.buildEmbeddingsUrl(
        request.model.providerConfig?.baseUrl ?? this.baseUrl,
      ),
      this.buildRequestInit(
        request.model.providerConfig?.apiKey ?? this.apiKey,
        {
          ...this.getForwardedProviderOptions(request.providerOptions),
          model: request.model.providerModel,
          input: request.input,
        },
        request.model,
        signal,
      ),
    );
    const payload = await this.readEmbeddingPayload(response, !response.ok);

    if (!response.ok || payload.error) {
      throwEmbeddingRequestFailed(response.status, payload, this.providerName);
    }

    if (!Array.isArray(payload.data) || payload.data.length === 0) {
      throwProviderResponseInvalid(
        "Embedding response does not contain any vectors.",
        undefined,
        this.providerName,
      );
    }

    const vectors = payload.data.map((item, index) => {
      if (
        typeof item.index !== "number" ||
        !Array.isArray(item.embedding) ||
        item.embedding.some(
          (value) => typeof value !== "number" || Number.isNaN(value),
        )
      ) {
        throwProviderResponseInvalid(
          "Embedding response contains an invalid vector item.",
          {
            index,
          },
          this.providerName,
        );
      }

      return {
        index: item.index,
        embedding: item.embedding,
      };
    });

    return {
      provider: request.model.provider,
      modelKey: request.model.modelKey,
      providerModel: request.model.providerModel,
      vectors,
      usage: parseOpenAICompatibleEmbeddingUsage(payload.usage, this.providerName, this.usageLogger),
      providerRequestId: readOptionalString(payload.id),
    };
  }

  async *stream(
    request: ResolvedLLMCompletionRequest,
  ): AsyncIterable<LLMStreamEvent> {
    const localLogger = new BailianOpenAICompatibleLocalLogger(request.providerOptions?.[ZOOK_LOG_BODY_MODE_OPTION] === "suppress" ? undefined : this.usageLogger, request.model.provider);
    const requestBody = {
      ...this.buildChatRequestBody(request),
      stream: true,
      stream_options: {
        ...this.getProviderStreamOptions(request.providerOptions),
        include_usage: true,
      },
    };
    const localLogModel = this.getLocalLogModel(request);
    const requestUrl = this.buildChatUrl(request.model.providerConfig?.baseUrl ?? this.baseUrl);
    localLogger.chatRequest({
      mode: "stream",
      url: requestUrl,
      ...localLogModel,
      providerModel: request.model.providerModel,
      body: requestBody,
      redactBody: this.shouldRedactProviderLog(request.providerOptions),
    });
    const streamOptions = this.getProviderStreamOptions(
      request.providerOptions,
    );
    const streamTimeouts = resolveStreamTimeouts(streamOptions);
    const cancellation = new LlmCallerCancellationScope(request.signal);
    const requestDiagnostics = createLlmUpstreamRequestDiagnostics({
      provider: request.model.provider, adapterType: this.providerName, modelKey: localLogModel.modelKey, providerModel: request.model.providerModel,
      requestUrl, diagnostics: this.diagnostics});
    const firstEventTimeout = setTimeout(() => {
      cancellation.abort(
        new DOMException(
          `${this.providerName} stream did not return response headers before the first-event timeout.`,
          "TimeoutError",
        ),
      );
    }, streamTimeouts.firstEventTimeoutMs);
    let completedNormally = false;
    try {
      let response: Response;
      try {
        response = await this.execute(
          requestUrl,
          this.buildRequestInit(
            request.model.providerConfig?.apiKey ?? this.apiKey, requestBody,
            request.model, cancellation.signal, requestDiagnostics.diagnosticId,
          ),
        );
      } catch (error) {
        cancellation.rethrow(error);
      }
      clearTimeout(firstEventTimeout);
      requestDiagnostics.onResponse(response);

      if (!response.ok) {
        const payload = await this.readJsonPayload(response, true);
        throwProviderRequestFailed(response.status, payload, this.providerName);
      }

      if (!response.body) {
        throwProviderResponseInvalid(
          "Streaming response body is missing.",
          undefined,
          this.providerName,
        );
      }

      const streamLog = localLogger.beginStream({
        ...localLogModel,
        providerModel: request.model.providerModel,
      });

      try {
        for await (const event of parseBailianOpenAICompatibleStream({
          body: response.body,
          responseStatus: response.status,
          modelKey: request.model.modelKey,
          providerName: this.providerName,
          parseChatUsage: (usage) =>
            parseOpenAICompatibleChatUsage(usage, this.providerName, this.usageLogger),
          logRawChunk: (chunk) => streamLog.rawStreamChunk({ chunk }),
          onBodyBytes: requestDiagnostics.onBodyBytes,
          onSseEvent: requestDiagnostics.onSseEvent,
          streamOptions,
        })) {
          yield event;
        }
        completedNormally = true;
      } catch (error) {
        if (request.signal?.aborted) {
          cancellation.rethrow(error);
        }
        streamLog.streamFailure({ error });
        throw error;
      }
    } catch (error) {
      if (request.signal?.aborted) {
        if (request.providerOptions?.[ZOOK_LOG_BODY_MODE_OPTION] === "suppress" && error instanceof ApplicationError) {
          throw suppressProviderError(error, this.providerName);
        }
        throw error;
      }
      const safeError = request.providerOptions?.[ZOOK_LOG_BODY_MODE_OPTION] === "suppress"
        ? suppressProviderError(error, this.providerName) : error;
      requestDiagnostics.reportFailure(safeError);
      throw safeError;
    } finally {
      clearTimeout(firstEventTimeout);
      cancellation.dispose(
        completedNormally
          ? undefined
          : new DOMException("LLM stream consumer closed.", "AbortError"),
      );
    }
  }

  private buildChatUrl(baseUrl: string): string {
    return `${normalizeBaseUrl(baseUrl)}/chat/completions`;
  }

  private getLocalLogModel(request: ResolvedLLMCompletionRequest): {
    modelKey: string;
  } {
    return {
      modelKey: request.model.resolvedModelKey || request.model.modelKey,
    };
  }

  private buildEmbeddingsUrl(baseUrl: string): string {
    return `${normalizeBaseUrl(baseUrl)}/embeddings`;
  }

  private buildHeaders(apiKey: string): Record<string, string> {
    return {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    };
  }

  protected buildUpstreamHeaders(model: ResolvedLLMModel, body: Record<string, unknown>) {
    return buildLlmUpstreamWireHeaders(model.upstreamHeaders, body.stream === true);
  }

  private buildRequestInit(
    apiKey: string, body: Record<string, unknown>, model: ResolvedLLMModel, signal?: AbortSignal,
    diagnosticId?: string,
  ): RequestInit {
    return {
      method: "POST",
      headers: {
        ...this.buildHeaders(apiKey),
        ...this.buildUpstreamHeaders(model, body),
        ...(diagnosticId ? buildUpstreamDiagnosticHeader(this.providerName, diagnosticId) : {}),
      },
      body: JSON.stringify(body),
      ...(signal ? { signal } : {}),
    };
  }

  private buildCompletionRequestInit(
    apiKey: string,
    timeoutMs: number,
    body: Record<string, unknown>,
    model: ResolvedLLMModel,
    signal?: AbortSignal,
  ): RequestInit {
    const timeout = timeoutMs > 0 ? AbortSignal.timeout(timeoutMs) : undefined;
    const requestSignal = signal && timeout ? AbortSignal.any([signal, timeout]) : signal ?? timeout;
    return this.buildRequestInit(apiKey, body, model, requestSignal);
  }

  protected buildChatRequestBody(
    request: ResolvedLLMCompletionRequest,
  ): Record<string, unknown> {
    return {
      ...this.getForwardedProviderOptions(resolveLowReasoningOptions(request)),
      model: request.model.providerModel,
      messages: request.messages.map((message) => {
        const hasReasoningContent =
          message.role === "assistant" &&
          Boolean(message.reasoningContent);
        const includeDeepSeekReasoningPlaceholder =
          shouldIncludeDeepSeekReasoningPlaceholder(request, message);
        return {
          role: message.role,
          ...(message.content === undefined ? {} : { content: message.content }),
          ...(message.toolCallId ? { tool_call_id: message.toolCallId } : {}),
          ...(hasReasoningContent || includeDeepSeekReasoningPlaceholder
            ? { reasoning_content: message.reasoningContent ?? "" }
            : {}),
          ...(Array.isArray(message.toolCalls) && message.toolCalls.length > 0
            ? {
                tool_calls: message.toolCalls.map((toolCall) => ({
                  id: toolCall.id,
                  type: "function",
                  function: {
                    name: toolCall.name,
                    arguments: JSON.stringify(toolCall.input ?? {}),
                  },
                })),
              }
            : {}),
        };
      }),
      ...(request.temperature === undefined
        ? {}
        : { temperature: request.temperature }),
      ...(request.maxTokens === undefined
        ? {}
        : { max_tokens: request.maxTokens }),
    };
  }

  private async execute(url: string, init: RequestInit): Promise<Response> {
    try {
      return await this.fetchImplementation(url, init);
    } catch (error) {
      if (isAbortError(error)) {
        throw new ApplicationError(
          504,
          "LLM_PROVIDER_REQUEST_FAILED",
          `${this.providerName} request timed out.`,
          {
            provider: this.providerName,
            reason: "timeout",
            cause: error instanceof Error ? error.message : String(error),
          },
        );
      }

      throw new ApplicationError(
        502,
        "LLM_PROVIDER_REQUEST_FAILED",
        `${this.providerName} request failed before a response was received.`,
        {
          provider: this.providerName,
          reason: "network_error",
          cause: error instanceof Error ? error.message : String(error),
        },
      );
    }
  }

  private async readJsonPayload(
    response: Response,
    allowInvalidJsonDetails: boolean,
  ): Promise<OpenAICompatibleResponsePayload> {
    const rawBody = await response.text();
    if (!rawBody) {
      throwProviderResponseInvalid("Provider response body is empty.", undefined, this.providerName);
    }

    try {
      return JSON.parse(rawBody) as OpenAICompatibleResponsePayload;
    } catch (error) {
      if (allowInvalidJsonDetails) {
        throwProviderRequestFailed(response.status, {
          message: `Provider returned non-JSON error payload: ${rawBody}`,
        }, this.providerName);
      }

      throwProviderResponseInvalid(
        "Provider response is not valid JSON.",
        {
          cause: error instanceof Error ? error.message : String(error),
          body: rawBody,
        },
        this.providerName,
      );
    }
  }

  private async readEmbeddingPayload(
    response: Response,
    allowInvalidJsonDetails: boolean,
  ): Promise<OpenAICompatibleEmbeddingPayload> {
    const rawBody = await response.text();
    if (!rawBody) {
      throwProviderResponseInvalid("Provider response body is empty.", undefined, this.providerName);
    }

    try {
      return JSON.parse(rawBody) as OpenAICompatibleEmbeddingPayload;
    } catch (error) {
      if (allowInvalidJsonDetails) {
        throwProviderRequestFailed(response.status, {
          message: `Provider returned non-JSON error payload: ${rawBody}`,
        }, this.providerName);
      }

      throwProviderResponseInvalid(
        "Provider response is not valid JSON.",
        {
          cause: error instanceof Error ? error.message : String(error),
          body: rawBody,
        },
        this.providerName,
      );
    }
  }

  private getProviderStreamOptions(
    providerOptions: Record<string, unknown> | undefined,
  ): Record<string, unknown> | undefined {
    if (!providerOptions) {
      return undefined;
    }

    const value = providerOptions.stream_options;
    return isRecord(value) ? value : undefined;
  }

  private getForwardedProviderOptions(
    providerOptions: Record<string, unknown> | undefined,
  ): Record<string, unknown> {
    if (!providerOptions) {
      return {};
    }
    const forwarded = { ...providerOptions };
    delete forwarded[ZOOK_LOG_BODY_MODE_OPTION];
    return forwarded;
  }

  private shouldRedactProviderLog(
    providerOptions: Record<string, unknown> | undefined,
  ): boolean {
    return providerOptions?.[ZOOK_LOG_BODY_MODE_OPTION] === "redacted" || providerOptions?.[ZOOK_LOG_BODY_MODE_OPTION] === "suppress";
  }

}
