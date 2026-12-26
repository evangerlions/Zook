import type { CompactionCounters } from "../ops/compaction-counters.ts";
import { CompactionRecovery, isHistory } from "./compaction-recovery.ts";
import type { AiNovelInvitationService } from "./invitations/invitation-service.ts";
import type { WebSearchService } from "./search/web-search.service.ts";
import { ApplicationError, badRequest } from "../../shared/errors.ts";
import { parseAiNovelClientModelSelection } from "./ai-novel-client-model-selection.ts";
import type { AiNovelCreditsRequestFlow } from "./credits/ai-novel-credits-request-flow.ts";
import type {
  LLMMessage,
  LLMManager,
  LLMCompletionResult,
  LLMUsage,
  LlmRoutingIdentity,
  LLMStreamEvent,
} from "../../services/llm-manager.ts";
import type {
  EmbeddingManager,
} from "../../services/embedding-manager.ts";
import type { StructuredLogger } from "../../infrastructure/logging/pino-logger.module.ts";
import type { ContentSafetyService } from "../../services/content-safety.service.ts";
import type {
  AccountRegion,
} from "../../shared/types.ts";
import {
  resolveAiNovelChatScene,
  resolveAiNovelEmbeddingScene,
} from "./ai-novel-llm-scenes.ts";
import {
  buildAiNovelCompletionRequestPlan,
  buildAiNovelStreamRequestPlan,
} from "./ai-novel-chat-request-plan.ts";
import type { AiNovelPromptProfile } from "./prompts/ai-novel-prompt-types.ts";
import {
  adaptBasicAiNovelStream,
  adaptKickoffAiNovelStream,
  adaptPromptedAiNovelStream,
} from "./ai-novel-llm-stream-adapter.ts";
import {
  assertNoClientModelSelection,
  normalizeEmbeddingInput,
  normalizeMessages,
  optionalAiNovelAgentProtocol,
  optionalNumber,
  optionalPositiveInteger,
  requireSceneKey,
} from "./ai-novel-llm-request-validation.ts";
import {
  aiNovelUsageOwner,
  buildAiNovelFallbackToolCallId,
  normalizeAiNovelPromptedToolCall,
  normalizeAiNovelToolCallId,
} from "./ai-novel-llm-tool-call-utils.ts";
import {
  logAiNovelRejectedChapterInput,
  mapAndLogAiNovelUpstreamError,
} from "./ai-novel-upstream-errors.ts";
import { compactAiNovelRequestPlan, resolveWritingReminderIndex } from "./ai-novel-context-compaction.ts";
import {
  assertAiNovelImportStepFits,
  isAiNovelFinalHotStep,
  preservesAiNovelImportHistory,
  resolveAiNovelColdBatchModelKey,
} from "./ai-novel-import-model-routing.ts";
import {
  completeRequiredToolViaStream,
  resolvePromptAssemblyCompletionText,
} from "./ai-novel-required-tool-completer.ts";
import {
  buildLocalDebugLlmRequestChunk,
  buildLocalDebugLlmRequestPayload,
} from "./ai-novel-local-debug-request.ts";
import type {
  AiNovelChatResponse,
  AiNovelChatStreamChunk,
  AiNovelEmbeddingsResponse,
} from "./ai-novel-llm-types.ts";
import type { AiNovelModelSelectionConfigService } from "./ai-novel-model-selection-config.service.ts";
import { AI_NOVEL_APP_ID } from "./ai-novel-constants.ts";
import {
  AiNovelConversationRecordService,
} from "./ai-novel-conversation-record.service.ts";
import {
  buildAiNovelConversationDebugMetadata,
  type AiNovelConversationDebugMetadata,
} from "./ai-novel-conversation-debug.ts";
import {
  conversationFailureFields,
  conversationUsageFromError,
  latestUserMessageText,
  recordAiNovelConversationResult,
} from "./ai-novel-conversation-result.ts";
import {
  extractAiNovelConversationRecordIds,
} from "./ai-novel-conversation-record-ids.ts";
import {
  isRetryableAiNovelStreamError,
  streamWithAiNovelModelRetry,
} from "./ai-novel-stream-retry.ts";

import type { LlmUpstreamTrace } from "../../services/llm-upstream-headers.ts";

type AiNovelStreamRequestPlan = ReturnType<typeof buildAiNovelStreamRequestPlan>;

interface AiNovelLlmRequestContext {
  onUsageFinalized?: import("../../services/llm-manager-types.ts").LLMCompletionRequest["onUsageFinalized"];
  requirePointPricing?: boolean;
  usageOwner?: { appId: "ai_novel"; userId: string };
  routingIdentity?: LlmRoutingIdentity;
  upstreamTrace?: LlmUpstreamTrace;
  signal?: AbortSignal;
}

export type {
  AiNovelChatResponse,
  AiNovelChatStreamChunk,
  AiNovelEmbeddingsResponse,
  AiNovelUsagePayload,
} from "./ai-novel-llm-types.ts";

interface AiNovelRequestOptions {
  onUsageFinalized?: import("../../services/llm-manager-types.ts").LLMCompletionRequest["onUsageFinalized"];
  exposeLocalDebug?: boolean;
  captureConversationDebug?: boolean;
  requestId?: string;
  turnStartedAtMs?: number;
  userId?: string;
  routingIdentity?: LlmRoutingIdentity;
  locale?: string;
  appVersion?: string;
  accountRegion?: AccountRegion;
  signal?: AbortSignal;
}

export class AiNovelLlmService {
  private static readonly STREAMED_COMPLETION_FIRST_CONTENT_TIMEOUT_MS = 20_000;
  private static readonly EMBEDDING_MODEL_KEY = "text-embedding-v4";

  constructor(
    readonly creditsFlow: AiNovelCreditsRequestFlow,
    private readonly llmManager: LLMManager,
    private readonly embeddingManager: EmbeddingManager,
    private readonly modelSelectionConfigService: AiNovelModelSelectionConfigService,
    private readonly logger?: StructuredLogger,
    private readonly contentSafetyService?: ContentSafetyService,
    private readonly conversationRecordService?: AiNovelConversationRecordService,
    readonly webSearch?: WebSearchService,
    private readonly compactionCounters?: CompactionCounters,
    readonly invitations?: AiNovelInvitationService,
  ) {}

  async createChatCompletion(
    body: Record<string, unknown>,
    options: AiNovelRequestOptions = {},
  ): Promise<AiNovelChatResponse> {
    return this.creditsFlow.complete(body, { ...options, turnStartedAtMs: Date.now() }, (measured) =>
      new CompactionRecovery(this.contentSafetyService, this.logger, this.compactionCounters).complete(body, measured,
        messages => this.executeChatCompletion(body, measured, messages)));
  }

  async getPublicModels() {
    const [models, autoFree] = await Promise.all([
      this.modelSelectionConfigService.getPublicModels(), this.modelSelectionConfigService.getAutoFree(),
    ]);
    return { models, autoFree };
  }

  private async executeChatCompletion(
    body: Record<string, unknown>,
    options: AiNovelRequestOptions = {},
    history?: LLMMessage[],
  ): Promise<AiNovelChatResponse> {
    const providerRequestStarted = new Date();
    assertNoClientModelSelection(body);
    const modelSelection = parseAiNovelClientModelSelection(body.modelSelection);
    const sceneKey = requireSceneKey(body);
    const scene = resolveAiNovelChatScene(sceneKey);
    if (scene.sceneKey === "kickoff_turn") {
      badRequest("REQ_INVALID_BODY", "kickoff_turn requires stream=true.");
    }
    if (scene.requiresStream) {
      badRequest("REQ_INVALID_BODY", `${scene.sceneKey} requires stream=true.`);
    }
    const sceneRouteKey = scene.sceneKey;
    const agentProtocol = optionalAiNovelAgentProtocol(body.agentProtocol);
    const messages = history ?? normalizeMessages(body.messages);
    await this.assertLatestUserInputAllowed(options, messages, scene.sceneKey);
    const userText = latestUserMessageText(messages);
    const conversationRecordIds = extractAiNovelConversationRecordIds(body);
    let serverCompacted = false, usage: LLMUsage | undefined;
    let conversationDebug: AiNovelConversationDebugMetadata | undefined;
    const conversationContext = {
      recordService: scene.sceneKey === "import_chapter_segmentation" ? undefined : this.conversationRecordService,
      logger: this.logger,
      userId: options.userId,
      did: options.routingIdentity?.did,
      requestId: options.requestId,
      ...conversationRecordIds,
      sceneKey: scene.sceneKey,
      userText,
    };
    try {
      const chapterSettings = scene.sceneKey === "import_chapter_segmentation"
        ? await this.modelSelectionConfigService.resolveImportChapterSettings(modelSelection)
        : undefined;
      const modelKey = chapterSettings?.modelKey
        ?? resolveAiNovelColdBatchModelKey(scene.sceneKey, body.context)
        ?? await this.modelSelectionConfigService.resolveChatModelKey(
          options.routingIdentity,
          { selection: modelSelection },
        );
      const requestPlan = buildAiNovelCompletionRequestPlan({
        appVersion: options.appVersion,
        accountRegion: options.accountRegion,
        agentProtocol,
        context: body.context,
        locale: options.locale,
        messages,
        scene,
        chapterThinking: chapterSettings?.enableThinking,
      });
      conversationDebug = options.captureConversationDebug
        ? buildAiNovelConversationDebugMetadata(requestPlan)
        : undefined;
      const temperature =
        optionalNumber(body.temperature, "temperature") ??
        scene.defaultTemperature;
      const requestedMaxTokens =
        optionalPositiveInteger(body.maxTokens, "maxTokens") ??
        scene.defaultMaxTokens;
      const maxContextTokens = await this.resolveImportContextBudget(scene.sceneKey);
      const compactedPlan = compactAiNovelRequestPlan(
        requestPlan,
        requestedMaxTokens,
        this.logger,
        {
          requestId: options.requestId, sceneKey: scene.sceneKey, maxContextTokens,
          preserveImportHistory: preservesAiNovelImportHistory(scene.sceneKey, body.context),
          preserveOutputBudget: isAiNovelFinalHotStep(scene.sceneKey, body.context),
          writingReminderIndex: resolveWritingReminderIndex(scene.sceneKey, agentProtocol, body.context),
        },
      );
      assertAiNovelImportStepFits(scene.sceneKey, body.context, compactedPlan.compaction.withinBudget);
      const { plan: providerRequestPlan, maxTokens } = compactedPlan;
      serverCompacted = compactedPlan.compaction.didCompact;
      const shouldUseStreamedCompletion = Boolean(scene.completeViaStream);
      const llmRequestContext: AiNovelLlmRequestContext = {
        upstreamTrace: {
          requestId: options.requestId,
          sessionId: conversationRecordIds.sessionId,
          turnId: conversationRecordIds.turnId,
          turnStartedAtMs: options.turnStartedAtMs,
        },
        onUsageFinalized: options.onUsageFinalized,
        requirePointPricing: Boolean(options.onUsageFinalized),
        ...aiNovelUsageOwner(options),
        ...(options.routingIdentity
          ? { routingIdentity: options.routingIdentity }
          : {}),
      };
      const llmRequest = {
        sceneKey: sceneRouteKey,
        modelKey,
        messages: providerRequestPlan.messages,
        temperature: scene.sceneKey === "import_chapter_segmentation" ? undefined : temperature,
        maxTokens,
        ...(providerRequestPlan.providerOptions
          ? { providerOptions: providerRequestPlan.providerOptions }
          : {}),
        ...llmRequestContext,
      };
      const result: LLMCompletionResult =
        shouldUseStreamedCompletion && providerRequestPlan.forcedToolName
          ? await completeRequiredToolViaStream(this.llmManager, {
              sceneRouteKey,
              modelKey,
              messages: providerRequestPlan.messages,
              temperature: scene.sceneKey === "import_chapter_segmentation" ? undefined : temperature,
              maxTokens,
              maxContextTokens,
              ...(providerRequestPlan.providerOptions
                ? { providerOptions: providerRequestPlan.providerOptions }
                : {}),
              messagesAlreadyCompacted: true,
              onContextCompacted: () => {
                serverCompacted = true;
              },
              ...llmRequestContext,
              forcedToolName: providerRequestPlan.forcedToolName,
            })
          : shouldUseStreamedCompletion
            ? await this.llmManager.completeViaStream(llmRequest, {
                firstContentTimeoutMs:
                  AiNovelLlmService.STREAMED_COMPLETION_FIRST_CONTENT_TIMEOUT_MS,
              })
            : await this.llmManager.complete(llmRequest);
      usage = result.usage;
      if (history && result.finishReason === "content_filter") {
        throw new ApplicationError(422, "AI_INPUT_CONTENT_SENSITIVE", "Compaction filtered");
      }
      const completionContent = resolvePromptAssemblyCompletionText(
        providerRequestPlan.forcedToolName,
        result,
      );
      const response: AiNovelChatResponse = {
        sceneKey: scene.sceneKey,
        completion: {
          sceneRouteKey,
          provider: result.provider,
          providerModel: result.providerModel,
          content: completionContent,
          ...(result.toolCalls?.length ? { toolCalls: result.toolCalls } : {}),
          ...(result.reasoningText
            ? { reasoningText: result.reasoningText }
            : {}),
          ...(result.finishReason ? { finishReason: result.finishReason } : {}),
          ...(result.providerRequestId
            ? { providerRequestId: result.providerRequestId }
            : {}),
        },
        ...(options.exposeLocalDebug === true && scene.sceneKey !== "import_chapter_segmentation"
          ? {
              localDebugLlmRequest: buildLocalDebugLlmRequestPayload({
                sceneKey: scene.sceneKey,
                sceneRouteKey,
                messages: providerRequestPlan.messages,
                temperature,
                maxTokens,
                providerOptions: providerRequestPlan.providerOptions,
                profile: providerRequestPlan.profile,
                stream: shouldUseStreamedCompletion,
              }),
            }
          : {}),
      };
      await recordAiNovelConversationResult({
        ...conversationContext,
        assistantText: completionContent,
        outcome: "success",
        serverCompacted,
        usage,
        conversationDebug,
      });
      await this.invitations?.recordChapterSuccess(scene.sceneKey, options.userId, providerRequestStarted, options.signal);
      return response;
    } catch (error) {
      const mappedError = this.mapAndLogUpstreamError(error, {
        stage: "chat",
        requestId: options.requestId,
        sceneKey: scene.sceneKey,
        sceneRouteKey,
        profile: scene.profile,
      });
      usage ??= conversationUsageFromError(mappedError);
      const failure = conversationFailureFields(mappedError);
      await recordAiNovelConversationResult({
        ...conversationContext,
        assistantText: "",
        outcome: "failure",
        serverCompacted,
        usage,
        ...failure,
        conversationDebug,
      });
      throw mappedError;
    }
  }
  async *createChatCompletionStream(
    body: Record<string, unknown>,
    options: AiNovelRequestOptions = {},
  ): AsyncIterable<AiNovelChatStreamChunk> {
    yield* this.creditsFlow.stream(body, { ...options, turnStartedAtMs: Date.now() }, (measured) =>
      new CompactionRecovery(this.contentSafetyService, this.logger, this.compactionCounters).stream(body, measured,
        messages => this.executeChatCompletionStream(body, measured, messages)));
  }

  private async *executeChatCompletionStream(
    body: Record<string, unknown>,
    options: AiNovelRequestOptions = {},
    history?: LLMMessage[],
  ): AsyncIterable<AiNovelChatStreamChunk> {
    const providerRequestStarted = new Date();
    assertNoClientModelSelection(body);
    const modelSelection = parseAiNovelClientModelSelection(body.modelSelection);
    const sceneKey = requireSceneKey(body);
    const scene = resolveAiNovelChatScene(sceneKey);
    if (scene.supportsStream === false) {
      badRequest("REQ_INVALID_BODY", `${scene.sceneKey} requires stream=false.`);
    }
    const sceneRouteKey = scene.sceneKey;
    const agentProtocol = optionalAiNovelAgentProtocol(body.agentProtocol);
    const messages = history ?? normalizeMessages(body.messages);
    await this.assertLatestUserInputAllowed(options, messages, scene.sceneKey);
    const userText = latestUserMessageText(messages);
    const conversationRecordIds = extractAiNovelConversationRecordIds(body);
    const temperature =
      optionalNumber(body.temperature, "temperature") ??
      scene.defaultTemperature;
    const requestedMaxTokens =
      optionalPositiveInteger(body.maxTokens, "maxTokens") ??
      scene.defaultMaxTokens;
    let serverCompacted = false, usage: LLMUsage | undefined;
    let didRecordConversation = false;
    let conversationDebug: AiNovelConversationDebugMetadata | undefined;
    const conversationContext = {
      recordService: scene.sceneKey === "import_chapter_segmentation" ? undefined : this.conversationRecordService,
      logger: this.logger,
      userId: options.userId,
      did: options.routingIdentity?.did,
      requestId: options.requestId,
      ...conversationRecordIds,
      sceneKey: scene.sceneKey,
      userText,
    };
    const llmRequestContext: AiNovelLlmRequestContext = {
      upstreamTrace: {
        requestId: options.requestId,
        sessionId: conversationRecordIds.sessionId,
        turnId: conversationRecordIds.turnId,
        turnStartedAtMs: options.turnStartedAtMs,
      },
      onUsageFinalized: options.onUsageFinalized,
      requirePointPricing: Boolean(options.onUsageFinalized),
      ...aiNovelUsageOwner(options),
      ...(options.routingIdentity
        ? { routingIdentity: options.routingIdentity }
        : {}),
      ...(options.signal ? { signal: options.signal } : {}),
    };
    try {
      const chapterSettings = scene.sceneKey === "import_chapter_segmentation"
        ? await this.modelSelectionConfigService.resolveImportChapterSettings(modelSelection)
        : undefined;
      const fixedModelKey = chapterSettings?.modelKey
        ?? resolveAiNovelColdBatchModelKey(scene.sceneKey, body.context);
      const requestPlan = buildAiNovelStreamRequestPlan({
        webSearchEnabled: await this.webSearch?.available(options.accountRegion) ?? false,
        appVersion: options.appVersion,
        accountRegion: options.accountRegion,
        agentProtocol,
        context: body.context,
        locale: options.locale,
        messages,
        scene,
        chapterThinking: chapterSettings?.enableThinking,
      });
      const maxContextTokens = await this.resolveImportContextBudget(scene.sceneKey);
      const compactedPlan = compactAiNovelRequestPlan(
        requestPlan,
        requestedMaxTokens,
        this.logger,
        {
          requestId: options.requestId, sceneKey: scene.sceneKey, maxContextTokens,
          preserveImportHistory: preservesAiNovelImportHistory(scene.sceneKey, body.context),
          preserveOutputBudget: isAiNovelFinalHotStep(scene.sceneKey, body.context),
          writingReminderIndex: resolveWritingReminderIndex(scene.sceneKey, agentProtocol, body.context),
        },
      );
      assertAiNovelImportStepFits(scene.sceneKey, body.context, compactedPlan.compaction.withinBudget);
      const { plan: providerRequestPlan, maxTokens } = compactedPlan;
      serverCompacted = compactedPlan.compaction.didCompact;
      conversationDebug = options.captureConversationDebug
        ? buildAiNovelConversationDebugMetadata(requestPlan)
        : undefined;
      let initiallyYielded = false;
      if (options.exposeLocalDebug === true && scene.sceneKey !== "import_chapter_segmentation") {
        initiallyYielded = true;
        yield buildLocalDebugLlmRequestChunk({
          sceneKey: scene.sceneKey,
          sceneRouteKey,
          messages: providerRequestPlan.messages,
          temperature,
          maxTokens,
          providerOptions: providerRequestPlan.providerOptions,
          profile: providerRequestPlan.profile,
        });
      }
      const stream = streamWithAiNovelModelRetry({
        initiallyYielded,
        resolveModelKey: (excludedModelKeys) =>
          fixedModelKey
            ? Promise.resolve(fixedModelKey)
            : this.modelSelectionConfigService.resolveChatModelKey(
                options.routingIdentity,
                { excludedModelKeys, selection: modelSelection },
              ),
        run: (modelKey) =>
          this.runAiNovelStreamAttempt({
            modelKey,
            requestId: options.requestId,
            requestPlan: providerRequestPlan,
            sceneRouteKey,
            temperature: scene.sceneKey === "import_chapter_segmentation" ? undefined : temperature,
            maxTokens,
            llmRequestContext,
          }),
        shouldRetry: (error) => fixedModelKey === undefined && modelSelection.mode === "auto" && isRetryableAiNovelStreamError(error),
        onRetry: (modelKey, error) => {
          this.logger?.warn("AINovel stream failed before first chunk; retrying with another model", {
            modelKey,
            requestId: options.requestId,
            error,
          });
        },
      });
      for await (const chunk of stream) {
        if (history && chunk.type === "done" && chunk.completion.finishReason === "content_filter") {
          throw new ApplicationError(422, "AI_INPUT_CONTENT_SENSITIVE", "Compaction filtered");
        }
        if (chunk.type === "usage" || chunk.type === "done") usage = chunk.usage ?? usage;
        if (chunk.type === "done" && !didRecordConversation) {
          await recordAiNovelConversationResult({
            ...conversationContext,
            assistantText: chunk.completion.content,
            outcome: "success",
            serverCompacted,
            usage,
            conversationDebug,
          });
          didRecordConversation = true;
          await this.invitations?.recordChapterSuccess(scene.sceneKey, options.userId, providerRequestStarted, options.signal);
        }
        yield chunk;
      }
    } catch (error) {
      const mappedError = this.mapAndLogUpstreamError(error, {
        stage: "chat_stream",
        requestId: options.requestId,
        sceneKey: scene.sceneKey,
        sceneRouteKey,
        profile: scene.profile,
      });
      if (!didRecordConversation) {
        await recordAiNovelConversationResult({
          ...conversationContext,
          assistantText: "",
          outcome: "failure",
          serverCompacted,
          usage,
          ...conversationFailureFields(mappedError),
          conversationDebug,
        });
      }
      throw mappedError;
    }
  }
  private async *runAiNovelStreamAttempt(input: {
    modelKey: string;
    requestId?: string;
    requestPlan: AiNovelStreamRequestPlan;
    sceneRouteKey: string;
    temperature: number | undefined;
    maxTokens: number;
    llmRequestContext: AiNovelLlmRequestContext;
  }): AsyncIterable<AiNovelChatStreamChunk> {
    const events = this.llmManager.stream({
      sceneKey: input.sceneRouteKey,
      modelKey: input.modelKey,
      messages: input.requestPlan.messages,
      temperature: input.temperature,
      maxTokens: input.maxTokens,
      ...(input.requestPlan.providerOptions
        ? { providerOptions: input.requestPlan.providerOptions }
        : {}),
      ...input.llmRequestContext,
    });
    try {
      yield* this.adaptAiNovelStream({
        sceneRouteKey: input.sceneRouteKey,
        requestPlan: input.requestPlan,
        events,
      });
    } catch (error) {
      logAiNovelRejectedChapterInput(error, {
        requestId: input.requestId,
        sceneKey: input.sceneRouteKey,
        modelKey: input.modelKey,
        messages: input.requestPlan.messages,
      }, this.logger);
      throw error;
    }
  }
  private adaptAiNovelStream(input: {
    sceneRouteKey: string;
    requestPlan: AiNovelStreamRequestPlan;
    events: AsyncIterable<LLMStreamEvent>;
  }): AsyncIterable<AiNovelChatStreamChunk> {
    switch (input.requestPlan.adapter) {
      case "kickoff":
        return adaptKickoffAiNovelStream({
          sceneRouteKey: input.sceneRouteKey,
          events: input.events,
          normalizeToolCall: (toolCall, fallbackIndex) => ({
            ...toolCall,
            id: normalizeAiNovelToolCallId(
              toolCall.id,
              buildAiNovelFallbackToolCallId(
                input.sceneRouteKey,
                "kickoff",
                fallbackIndex,
              ),
            ),
          }),
        });
      case "imported_kickoff":
        return adaptKickoffAiNovelStream({
          sceneRouteKey: input.sceneRouteKey,
          events: input.events,
          normalizeToolCall: (toolCall, fallbackIndex) =>
            normalizeAiNovelPromptedToolCall(
              toolCall,
              input.sceneRouteKey,
              fallbackIndex,
            ),
        });
      case "prompted":
        return adaptPromptedAiNovelStream({
          sceneRouteKey: input.sceneRouteKey,
          profile: input.requestPlan.profile,
          events: input.events,
          normalizeToolCall: (toolCall, fallbackIndex) =>
            normalizeAiNovelPromptedToolCall(
              toolCall,
              input.sceneRouteKey,
              fallbackIndex,
            ),
        });
      case "basic":
        return adaptBasicAiNovelStream({
          sceneRouteKey: input.sceneRouteKey,
          events: input.events,
        });
      default:
        return assertNeverRequestPlan(input.requestPlan);
    }
  }
  async createEmbeddings(
    body: Record<string, unknown>,
    options: AiNovelRequestOptions = {},
  ): Promise<AiNovelEmbeddingsResponse> {
    return this.creditsFlow.embeddings(body, options, (measured) => this.executeEmbeddings(body, measured));
  }

  private async executeEmbeddings(
    body: Record<string, unknown>,
    options: AiNovelRequestOptions = {},
  ): Promise<AiNovelEmbeddingsResponse> {
    assertNoClientModelSelection(body);
    if (body.modelSelection !== undefined) {
      badRequest("REQ_INVALID_BODY", "Embedding uses its dedicated model; modelSelection is only allowed for chat.");
    }

    const sceneKey = requireSceneKey(body);
    const scene = resolveAiNovelEmbeddingScene(sceneKey);
    const sceneRouteKey = scene.sceneKey;
    const input = normalizeEmbeddingInput(body.input);

    try {
      const result = await this.embeddingManager.embed({
        upstreamTrace: { requestId: options.requestId },
        signal: options.signal,
        onUsageFinalized: options.onUsageFinalized,
        requirePointPricing: Boolean(options.onUsageFinalized),
        modelKey: AiNovelLlmService.EMBEDDING_MODEL_KEY,
        input,
        ...aiNovelUsageOwner(options),
        ...(options.routingIdentity
          ? { routingIdentity: options.routingIdentity }
          : {}),
      });

      return {
        sceneKey: scene.sceneKey,
        sceneRouteKey,
        provider: result.provider,
        providerModel: result.providerModel,
        vectors: result.vectors,
        ...(result.providerRequestId
          ? { providerRequestId: result.providerRequestId }
          : {}),
      };
    } catch (error) {
      throw this.mapAndLogUpstreamError(error, {
        stage: "embedding",
        requestId: options.requestId,
        sceneKey: scene.sceneKey,
        sceneRouteKey,
      });
    }
  }

  private async assertLatestUserInputAllowed(
    options: Pick<AiNovelRequestOptions, "userId" | "requestId" | "routingIdentity">,
    messages: LLMMessage[],
    sceneKey: string,
  ): Promise<void> {
    const latestUserMessage = [...messages]
      .reverse()
      .find((message) => message.role === "user");
    const content = latestUserMessage?.content?.trim();
    if (!content || !this.contentSafetyService) {
      return;
    }

    await this.contentSafetyService.assertUserInputAllowed({
      appId: AI_NOVEL_APP_ID,
      userId: options.userId,
      did: options.routingIdentity?.did,
      requestId: options.requestId,
      taskType: sceneKey,
      text: content,
    }, isHistory(sceneKey, content) ? (masked) => { latestUserMessage!.content = masked; void this.compactionCounters?.record("keywordMasked"); } : undefined);
  }

  private resolveImportContextBudget(sceneKey: string): Promise<number> | undefined {
    if (sceneKey === "import_book_agent" || sceneKey === "import_chapter_segmentation") {
      return this.modelSelectionConfigService.getImportContextBudget();
    }
    return undefined;
  }

  private mapAndLogUpstreamError(
    error: unknown,
    context: {
      stage: "chat" | "chat_stream" | "embedding";
      requestId?: string;
      sceneKey: string;
      sceneRouteKey: string;
      profile?: AiNovelPromptProfile;
    },
  ): unknown {
    return mapAndLogAiNovelUpstreamError(error, context, this.logger);
  }
}

function assertNeverRequestPlan(plan: never): never {
  throw new Error(
    `Unsupported AINovel stream request plan: ${String(
      (plan as { adapter?: unknown }).adapter,
    )}`,
  );
}
