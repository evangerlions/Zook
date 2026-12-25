import { prepareLlmUpstreamHeaders } from "./llm-upstream-headers.ts";
import type { LlmRouteRef } from "./llm-health.service.ts";
import type {
  LLMCompletionRequest,
  LLMManagerOptions,
  LLMMessage,
  LLMModelRegistry,
  LLMProvider,
  LLMProviderName,
  LLMRole,
  ResolvedLLMCompletionRequest,
} from "./llm-manager-types.ts";
import {
  ApplicationError,
  badRequest,
  internalError,
} from "../shared/errors.ts";
import type {
  LlmModelConfig,
  LlmProviderConfig,
  LlmServiceConfig,
} from "../shared/types.ts";
import { evaluateLlmRoutes, selectLlmRoute } from "./llm-routing-score.ts";
import {
  hasStableLlmRoutingInputs,
  resolveLlmRoutingUnit,
} from "./llm-routing-affinity.ts";

const VALID_ROLES = new Set<LLMRole>(["system", "user", "assistant", "tool"]);

export interface ResolvedLlmRequest {
  request: ResolvedLLMCompletionRequest;
  routeRef: LlmRouteRef;
  routingConfigRevision?: number;
  circuitBreakerEnabled: boolean;
}

interface LlmRequestResolverOptions {
  providers: Record<LLMProviderName, LLMProvider>;
  modelRegistry: LLMModelRegistry;
  managerOptions: LLMManagerOptions;
}

export class LlmRequestResolver {
  constructor(private readonly options: LlmRequestResolverOptions) {}

  async resolve(request: LLMCompletionRequest): Promise<ResolvedLlmRequest> {
    const messages = this.validateMessages(request.messages);
    const requestedModelKey = request.modelKey.trim();
    const runtimeSnapshot =
      await this.options.managerOptions.commonLlmConfigService?.getRuntimeConfigSnapshot();

    if (runtimeSnapshot) {
      return this.resolveConfiguredRequest(
        request,
        messages,
        requestedModelKey,
        runtimeSnapshot.config,
        runtimeSnapshot.revision,
      );
    }

    return this.resolveRegistryRequest(request, messages, requestedModelKey);
  }

  private validateMessages(messagesInput: LLMCompletionRequest["messages"]): LLMMessage[] {
    if (!Array.isArray(messagesInput) || messagesInput.length === 0) {
      badRequest("REQ_INVALID_BODY", "messages must contain at least one item.");
    }

    return messagesInput.map((message) => {
      if (!VALID_ROLES.has(message.role)) {
        badRequest("REQ_INVALID_BODY", `Unsupported LLM role: ${String(message.role)}.`);
      }

      if (message.role === "tool") {
        return this.validateToolMessage(message);
      }

      const hasToolCalls =
        Array.isArray(message.toolCalls) && message.toolCalls.length > 0;
      const reasoningContent =
        message.role === "assistant" && message.reasoningContent?.trim()
          ? message.reasoningContent.trim()
          : undefined;
      if (typeof message.content !== "string") {
        badRequest("REQ_INVALID_BODY", "LLM message content must be a string.");
      }
      if (!hasToolCalls && !reasoningContent && !message.content.trim()) {
        badRequest(
          "REQ_INVALID_BODY",
          "LLM message content must be a non-empty string unless assistant reasoningContent or toolCalls are present.",
        );
      }

      return {
        role: message.role,
        content: message.content,
        ...(reasoningContent ? { reasoningContent } : {}),
        ...(hasToolCalls ? { toolCalls: message.toolCalls } : {}),
      };
    });
  }

  private validateToolMessage(message: LLMMessage): LLMMessage {
    if (typeof message.toolCallId !== "string" || !message.toolCallId.trim()) {
      badRequest("REQ_INVALID_BODY", "tool messages require toolCallId.");
    }
    if (typeof message.content !== "string") {
      badRequest("REQ_INVALID_BODY", "tool message content must be a string.");
    }
    return {
      role: message.role,
      content: message.content,
      toolCallId: message.toolCallId,
    };
  }

  private async resolveConfiguredRequest(
    request: LLMCompletionRequest,
    messages: LLMMessage[],
    requestedModelKey: string,
    commonConfig: LlmServiceConfig,
    routingConfigRevision?: number,
  ): Promise<ResolvedLlmRequest> {
    if (!commonConfig.enabled) {
      throw new ApplicationError(
        503,
        "LLM_SERVICE_NOT_CONFIGURED",
        "LLM service is not enabled.",
      );
    }

    const requestedKey = requestedModelKey || commonConfig.defaultModelKey;
    if (!requestedKey) {
      throw new ApplicationError(
        503,
        "LLM_SERVICE_NOT_CONFIGURED",
        "LLM default modelKey is not configured.",
      );
    }

    // 平台模型配置已收敛为统一逻辑标识后，仍被旧场景引用的模型键（如 LightTick 的
    // novel-structured）可能已不在 models 中；缺失时回退到平台默认对话模型，避免整条
    // 生成链路因单个历史别名不可用。配置校验保证 defaultModelKey 指向已存在的 chat 模型。
    const modelKey = commonConfig.models.some((item) => item.key === requestedKey)
      ? requestedKey
      : commonConfig.defaultModelKey;

    const selection = await this.resolveConfiguredModel(
      commonConfig,
      modelKey,
      request.routingIdentity,
    );
    const healthRouteRef = {
      modelKey: selection.routeModelKey,
      provider: selection.provider.key,
      providerModel: selection.route.providerModel,
      operation: "chat" as const,
    };
    const { routingIdentity, upstreamTrace, ...providerRequest } = request;
    const pointPricing = await this.resolvePointPricing(
      request.usageOwner?.appId,
      modelKey,
    );
    return {
      request: {
        ...providerRequest,
        messages,
        model: {
          provider: selection.provider.key,
          adapterType: selection.provider.type ?? selection.provider.key,
          upstreamHeaders: await prepareLlmUpstreamHeaders({
            provider: selection.provider.key,
            providerModel: selection.route.providerModel,
            config: commonConfig.upstreamHeaders,
            kind: "chat",
            usageOwner: request.usageOwner,
            did: routingIdentity?.did,
            trace: upstreamTrace,
          }, this.options.managerOptions.upstreamIdentityKey),
          modelKey,
          resolvedModelKey: selection.routeModelKey,
          providerModel: selection.route.providerModel,
          ...(pointPricing ? { pointPricing } : {}),
          ...(selection.route.openRouter ? { openRouter: selection.route.openRouter } : {}),
          providerConfig: {
            baseUrl: selection.provider.baseUrl,
            apiKey: selection.provider.apiKey,
            timeoutMs: selection.provider.timeoutMs,
          },
        },
      },
      routeRef: healthRouteRef,
      routingConfigRevision,
      circuitBreakerEnabled: Boolean(commonConfig.routeCircuitBreaker?.enabled),
    };
  }

  private async resolveRegistryRequest(
    request: LLMCompletionRequest,
    messages: LLMMessage[],
    modelKey: string,
  ): Promise<ResolvedLlmRequest> {
    if (!modelKey || !this.options.modelRegistry[modelKey]) {
      badRequest("LLM_MODEL_NOT_FOUND", `Unknown LLM modelKey: ${request.modelKey}.`);
    }

    const resolvedModel = this.options.modelRegistry[modelKey];
    if (!this.options.providers[resolvedModel.provider]) {
      internalError(`LLM provider ${resolvedModel.provider} is not configured.`);
    }

    const { routingIdentity, upstreamTrace, ...providerRequest } = request;
    const pointPricing = await this.resolvePointPricing(
      request.usageOwner?.appId,
      modelKey,
    );
    return {
      request: {
        ...providerRequest,
        messages,
        model: {
          provider: resolvedModel.provider,
          upstreamHeaders: await prepareLlmUpstreamHeaders({
            ...resolvedModel,
            kind: "chat",
            usageOwner: request.usageOwner,
            did: routingIdentity?.did,
            trace: upstreamTrace,
          }, this.options.managerOptions.upstreamIdentityKey),
          modelKey,
          resolvedModelKey: modelKey,
          providerModel: resolvedModel.providerModel,
          ...(pointPricing ? { pointPricing } : {}),
        },
      },
      routeRef: {
        modelKey,
        provider: resolvedModel.provider,
        providerModel: resolvedModel.providerModel,
        operation: "chat",
      },
      circuitBreakerEnabled: false,
    };
  }

  private resolvePointPricing(appId: string | undefined, modelKey: string) {
    return this.options.managerOptions.pointPricingResolver?.({ appId, modelKey });
  }

  private async resolveConfiguredModel(
    config: LlmServiceConfig,
    modelKey: string,
    routingIdentity?: LLMCompletionRequest["routingIdentity"],
  ): Promise<{
    provider: LlmProviderConfig;
    route: LlmModelConfig["routes"][number];
    routeModelKey: string;
  }> {
    const routeModelKey = modelKey;
    const model = config.models.find((item) => item.key === routeModelKey);

    if (!model) {
      badRequest("LLM_MODEL_NOT_FOUND", `Unknown LLM modelKey: ${modelKey}.`);
    }

    if (model.kind !== "chat") {
      badRequest(
        "LLM_MODEL_NOT_FOUND",
        `LLM modelKey ${routeModelKey} is not configured as a chat model.`,
      );
    }

    const providerMap = new Map(config.providers.map((item) => [item.key, item]));
    const stableIdentity = hasStableLlmRoutingInputs(
      routingIdentity?.did,
      routingIdentity?.uid,
    );
    const healthSnapshots = await Promise.all(model.routes.map((route) =>
      this.options.managerOptions.llmHealthService?.getRouteSnapshot({
        modelKey: model.key,
        provider: route.provider,
        providerModel: route.providerModel,
        operation: model.kind,
      }),
    ));
    const circuitReasons = await Promise.all(model.routes.map((route) =>
      this.options.managerOptions.llmRouteCircuitBreaker?.getOpenReason({
        modelKey: model.key,
        provider: route.provider,
        providerModel: route.providerModel,
        operation: "chat",
      }, Boolean(config.routeCircuitBreaker?.enabled)),
    ));
    const evaluation = evaluateLlmRoutes(
      model.strategy,
      model.routes.map((route, index) => ({
        route,
        providerEnabled: providerMap.get(route.provider)?.enabled ?? false,
        credentialMissing: providerMap.get(route.provider)?.credentialMissing,
        runtimeAvailable: Boolean(this.options.providers[providerMap.get(route.provider)?.type ?? route.provider]),
        circuitOpen: circuitReasons[index] !== undefined,
        healthScore: healthSnapshots[index]?.healthScore ?? 100,
      })),
    );
    const routingUnit = stableIdentity
      ? resolveLlmRoutingUnit(routingIdentity?.did, routingIdentity?.uid)
      : this.options.managerOptions.random?.() ??
        resolveLlmRoutingUnit(routingIdentity?.did, routingIdentity?.uid);
    const chosenRoute = selectLlmRoute(evaluation, () => routingUnit)?.route;
    const provider = chosenRoute && providerMap.get(chosenRoute.provider);
    if (!chosenRoute?.enabled || !provider?.enabled || !this.options.providers[provider.type ?? provider.key]) {
      const blockedRoutes = circuitReasons.filter((_, index) => evaluation.routes[index]?.ineligibleReason === "circuit_open");
      const reason = blockedRoutes.length === 0 ? undefined
        : blockedRoutes.every((reason) => reason === "insufficient_balance")
          ? "circuit_open_quota_exhausted" : "circuit_open";
      throw new ApplicationError(
        503,
        "LLM_ROUTE_NOT_AVAILABLE",
        `Model ${model.key} does not have a routable provider.`,
        reason ? { reason } : undefined,
      );
    }

    return {
      provider,
      route: chosenRoute,
      routeModelKey: model.key,
    };
  }

}
