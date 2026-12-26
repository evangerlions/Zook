import type { ApplicationDatabase } from "./infrastructure/database/application-database.ts";
import type { KVManager } from "./infrastructure/kv/kv-manager.ts";
import type { StructuredLogger } from "./infrastructure/logging/pino-logger.module.ts";
import { AiNovelStatisticsService } from "./services/ai-novel-statistics.service.ts";
import { createAiNovelStatisticsUsageOptions } from "./services/ai-novel-statistics-usage-recorder.ts";
import {
  AliyunTokenPlanProvider,
  ALIYUN_TOKEN_PLAN_PROVIDER_KEY,
} from "./services/aliyun-token-plan-provider.ts";
import { BAI_PROVIDER_KEY } from "./services/bai-openai-compatible-provider.ts";
import { createBaiAwareProvider } from "./services/bai-aware-provider.ts";
import { BailianOpenAICompatibleProvider } from "./services/bailian-openai-compatible-provider.ts";
import type { CommonLlmConfigService } from "./services/common-llm-config.service.ts";
import type { AiNovelModelPointPricingConfigService } from "./modules/ai-novel/ai-novel-model-point-pricing-config.service.ts";
import type { CommonPasswordConfigService } from "./services/common-password-config.service.ts";
import {
  EmbeddingManager,
  type EmbeddingProvider,
} from "./services/embedding-manager.ts";
import type { LlmHealthService } from "./services/llm-health.service.ts";
import type { LlmMetricsService } from "./services/llm-metrics.service.ts";
import { LlmSmokeTestService } from "./services/llm-smoke-test.service.ts";
import type { LlmRouteCircuitBreakerService } from "./services/llm-route-circuit-breaker.service.ts";
import { LlmRouteCircuitRecoveryService } from "./services/llm-route-circuit-recovery.service.ts";
import { LlmUpstreamIdentityKey } from "./services/llm-upstream-headers.ts";
import { LlmUpstreamDiagnosticsService } from "./services/llm-upstream-diagnostics.service.ts";
import {
  LocalAiNovelE2eProvider,
  shouldUseLocalAiNovelE2eProvider,
} from "./services/local-ainovel-e2e-provider.ts";
import { LLMManager, type LLMProvider } from "./services/llm-manager.ts";
import { OPENCODE_GO_PROVIDER_KEY, OPENDESIGN_PROVIDER_KEY, STEP_CODING_PLAN_PROVIDER_KEY, MINIMAX_CODING_PLAN_PROVIDER_KEY } from "./shared/llm-provider-type.ts";
import { MiniMaxCodingPlanProvider } from "./services/minimax-coding-plan-provider.ts";
import { StepCodingPlanProvider } from "./services/step-coding-plan-provider.ts";
import { OpenDesignProvider } from "./services/opendesign-provider.ts";
import { OpenCodeGoProvider } from "./services/opencode-go-provider.ts";
import { createOpenRouterAwareProvider } from "./services/openrouter-aware-provider.ts";
import { VolcengineProvider, VOLCENGINE_PROVIDER_KEY } from "./services/volcengine-provider.ts";
import {
  VolcengineAgentPlanProvider,
  VOLCENGINE_AGENT_PLAN_PROVIDER_KEY,
} from "./services/volcengine-agent-plan-provider.ts";

interface ApplicationAiRuntimeOptions {
  database: ApplicationDatabase;
  commonLlmConfigService: CommonLlmConfigService;
  aiNovelModelPointPricingConfigService: AiNovelModelPointPricingConfigService;
  commonPasswordConfigService: CommonPasswordConfigService;
  llmHealthService: LlmHealthService;
  llmMetricsService: LlmMetricsService;
  kvManager: KVManager;
  llmRouteCircuitBreaker: LlmRouteCircuitBreakerService;
  logger: StructuredLogger;
  llmProviders?: Record<string, LLMProvider>;
  embeddingProviders?: Record<string, EmbeddingProvider>;
}

export function createApplicationAiRuntime(
  options: ApplicationAiRuntimeOptions,
) {
  const aiNovelStatisticsService = new AiNovelStatisticsService(
    options.database,
  );
  const llmUpstreamDiagnostics = new LlmUpstreamDiagnosticsService(
    options.commonLlmConfigService,
    options.commonPasswordConfigService,
    options.kvManager,
    options.logger,
  );
  const bailianProvider = new BailianOpenAICompatibleProvider({
    logger: options.logger,
    diagnostics: llmUpstreamDiagnostics,
  });
  const baiProvider = createBaiAwareProvider(
    options.commonLlmConfigService,
    options.commonPasswordConfigService,
    options.logger,
    llmUpstreamDiagnostics,
  );
  const aliyunTokenPlanProvider = new AliyunTokenPlanProvider({
    logger: options.logger,
    diagnostics: llmUpstreamDiagnostics,
  });
  const miniMaxCodingPlanProvider = new MiniMaxCodingPlanProvider({
    logger: options.logger,
    diagnostics: llmUpstreamDiagnostics,
  });
  const stepCodingPlanProvider = new StepCodingPlanProvider({
    logger: options.logger,
    diagnostics: llmUpstreamDiagnostics,
  });
  const openDesignProvider = new OpenDesignProvider({
    logger: options.logger,
    diagnostics: llmUpstreamDiagnostics,
  });
  const openCodeGoProvider = new OpenCodeGoProvider({
    logger: options.logger,
    diagnostics: llmUpstreamDiagnostics,
  });
  const openRouterProvider = createOpenRouterAwareProvider(
    options.commonLlmConfigService,
    options.commonPasswordConfigService,
    options.logger,
    llmUpstreamDiagnostics,
  );
  const volcengineAgentPlanProvider = new VolcengineAgentPlanProvider({
    logger: options.logger,
    diagnostics: llmUpstreamDiagnostics,
  });
  const volcengineProvider = new VolcengineProvider({
    logger: options.logger,
    diagnostics: llmUpstreamDiagnostics,
  });
  const localAiNovelE2eProvider = shouldUseLocalAiNovelE2eProvider()
    ? new LocalAiNovelE2eProvider()
    : undefined;
  if (localAiNovelE2eProvider) {
    options.logger.info("using local AINovel E2E LLM provider", {
      appEnv: process.env.APP_ENV,
      nodeEnv: process.env.NODE_ENV,
    });
  }

  const llmProviders = options.llmProviders ?? {
    bailian: localAiNovelE2eProvider ?? bailianProvider,
    bailian_coding: localAiNovelE2eProvider ?? bailianProvider,
    [ALIYUN_TOKEN_PLAN_PROVIDER_KEY]:
      localAiNovelE2eProvider ?? aliyunTokenPlanProvider,
    [BAI_PROVIDER_KEY]: localAiNovelE2eProvider ?? baiProvider,
    openrouter: localAiNovelE2eProvider ?? openRouterProvider,
    [MINIMAX_CODING_PLAN_PROVIDER_KEY]: localAiNovelE2eProvider ?? miniMaxCodingPlanProvider,
    [STEP_CODING_PLAN_PROVIDER_KEY]: localAiNovelE2eProvider ?? stepCodingPlanProvider,
    [OPENDESIGN_PROVIDER_KEY]: localAiNovelE2eProvider ?? openDesignProvider,
    [OPENCODE_GO_PROVIDER_KEY]: localAiNovelE2eProvider ?? openCodeGoProvider,
    [VOLCENGINE_AGENT_PLAN_PROVIDER_KEY]:
      localAiNovelE2eProvider ?? volcengineAgentPlanProvider,
    [VOLCENGINE_PROVIDER_KEY]: localAiNovelE2eProvider ?? volcengineProvider,
  };
  const embeddingProviders = options.embeddingProviders ?? {
    bailian: localAiNovelE2eProvider ?? bailianProvider,
    bailian_coding: localAiNovelE2eProvider ?? bailianProvider,
    openrouter: localAiNovelE2eProvider ?? openRouterProvider,
    [OPENCODE_GO_PROVIDER_KEY]: localAiNovelE2eProvider ?? openCodeGoProvider,
  };
  const statisticsUsageOptions = createAiNovelStatisticsUsageOptions(
    aiNovelStatisticsService,
    options.logger,
    "chat",
  );
  const llmRouteCircuitRecoveryService = new LlmRouteCircuitRecoveryService(
    options.commonLlmConfigService,
    options.llmRouteCircuitBreaker,
    llmProviders,
    options.logger,
  );
  const managerOptions = {
    commonLlmConfigService: options.commonLlmConfigService,
    upstreamIdentityKey: new LlmUpstreamIdentityKey(options.kvManager),
    pointPricingResolver: ({ appId, modelKey }: { appId?: string; modelKey: string }) =>
      options.aiNovelModelPointPricingConfigService.resolveModelPointPricing(appId, modelKey),
    llmHealthService: options.llmHealthService,
    llmMetricsService: options.llmMetricsService,
    llmRouteCircuitBreaker: options.llmRouteCircuitBreaker,
    onLlmProviderBalanceFailure: (trigger: Parameters<typeof llmRouteCircuitRecoveryService.sweepProviderBalance>[0]) =>
      llmRouteCircuitRecoveryService.sweepProviderBalance(trigger),
    onLlmRouteCircuitConfirmation: (route: Parameters<typeof llmRouteCircuitRecoveryService.confirmRoute>[0]) =>
      llmRouteCircuitRecoveryService.confirmRoute(route),
    ...statisticsUsageOptions,
  };

  return {
    aiNovelStatisticsService,
    embeddingManager: new EmbeddingManager(
      embeddingProviders,
      undefined,
      { ...managerOptions, ...createAiNovelStatisticsUsageOptions(aiNovelStatisticsService, options.logger, "embedding") },
    ),
    llmManager: new LLMManager(llmProviders, undefined, managerOptions),
    llmSmokeTestService: new LlmSmokeTestService(
      options.commonLlmConfigService,
      options.kvManager,
      llmProviders,
      embeddingProviders,
    ),
    llmRouteCircuitRecoveryService,
  };
}
