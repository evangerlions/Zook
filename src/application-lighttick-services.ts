import { fetchReadingSource } from "./modules/lighttick/independent-reading/reading-fetch.ts";
import { ReadingWorkService } from "./modules/lighttick/independent-reading/reading-work.service.ts";
import { ReadingWorkRunner } from "./modules/lighttick/independent-reading/reading-work.runner.ts";
import { LearningContinuationService } from "./modules/lighttick/learning/learning-continuation.service.ts";
import { PlanningRoutineRunner } from "./modules/lighttick/planning/planning-routine-runner.ts";
import { annualDraftFlagsEnabled, annualDraftScene } from "./modules/lighttick/planning/annual-draft-context.ts";
import { buildLightTickPublicConfiguration } from "./modules/lighttick/lighttick-public-config.ts";
import { LightTickScopePolicy, scopeQueue } from "./modules/lighttick/lighttick-runtime-scope.ts";
import {PortfolioService} from "./modules/lighttick/investments/portfolio/portfolio.service.ts";
import {PortfolioRunner} from "./modules/lighttick/investments/portfolio/portfolio.runner.ts";
import {StrategyService} from "./modules/lighttick/investments/strategies/strategy.service.ts";
import {StrategyRunner} from "./modules/lighttick/investments/strategies/strategy.runner.ts";
import {ObservationWorkService} from "./modules/lighttick/investments/observations/observation.work-service.ts";
import {ObservationRunner} from "./modules/lighttick/investments/observations/observation.runner.ts";
import {ScreeningService} from "./modules/lighttick/investments/screening/screen.service.ts";
import {ScreeningRunner} from "./modules/lighttick/investments/screening/screen.runner.ts";
import {ResearchAIService} from "./modules/lighttick/investments/research-ai/research-ai.service.ts";
import {ResearchAIRunner} from "./modules/lighttick/investments/research-ai/research-ai.runner.ts";
import {GitHubService} from "./modules/lighttick/github/github.service.ts";
import { ManagedContentArchive } from "./modules/lighttick/github/managed-content-archive.ts";
import { ManagedRepositorySettings } from "./modules/lighttick/github/managed-repository-settings.ts";
import {GitHubKeyResolver} from "./modules/lighttick/github/github.crypto.ts";
import {GitHubTestRunner} from "./modules/lighttick/github/github-test.runner.ts";
import {PersonalModelService} from "./modules/lighttick/personal-model/personal-model.service.ts";
import {PersonalModelDispatcher} from "./modules/lighttick/personal-model/personal-model.dispatcher.ts";
import {PersonalModelTestRunner} from "./modules/lighttick/personal-model/personal-model-test.runner.ts";
import {AesGcmPayloadCryptoService} from "./services/aes-gcm-payload-crypto.service.ts";
import {PersonalModelKeyResolver} from "./modules/lighttick/personal-model/personal-model.crypto.ts";
import {MarketWorkService} from "./modules/lighttick/investments/market/market-work.service.ts";
import {MarketWorkRunner} from "./modules/lighttick/investments/market/market-work.runner.ts";
import {MarketPolicyService} from "./modules/lighttick/investments/market/market-policy.service.ts";
import {DailyMarketAdapter} from "./modules/lighttick/investments/market/market.adapter.ts";
import type {VersionedAppConfigService} from "./services/versioned-app-config.service.ts";
import {InvestmentLedgerService} from "./modules/lighttick/investments/ledger.service.ts";
import {InvestmentLedgerRunner} from "./modules/lighttick/investments/ledger.runner.ts";
import {InMemoryDatabase} from "./testing/in-memory-database.ts";
import { LightTickPlanningService } from "./modules/lighttick/planning/planning.service.ts";
import { LearningRouteService } from "./modules/lighttick/learning/learning-route.service.ts";
import { LearningWorkService } from "./modules/lighttick/learning/learning-work.service.ts";
import { LearningWorkRunner } from "./modules/lighttick/learning/learning-work.runner.ts";
import { CourseReferenceSearch } from "./modules/lighttick/learning/course-reference-search.ts";
import { fetchLearningSource } from "./modules/lighttick/learning/learning-sources.ts";
import { ReadingDiscoveryService, READING_DISCOVERY_CONFIG_KEY, defaultReadingDiscoveryConfig, parseReadingDiscoveryConfig } from "./modules/lighttick/reading/reading-discovery.service.ts";
import { ReadingTranslationService } from "./modules/lighttick/reading/reading-translation.service.ts";
import type { StorageService } from "./infrastructure/files/storage.service.ts";
import type { PersistentFileStore } from "./infrastructure/files/persistent-file-store.ts";
import { ApplicationError } from "./shared/errors.ts";
import type { ApplicationDatabase } from "./infrastructure/database/application-database.ts";
import { PostgresDatabase } from "./infrastructure/database/postgres/postgres-database.ts";
import type { JobQueue } from "./infrastructure/queue/job-queue.ts";
import { LightTickAiRunner } from "./modules/lighttick/ai/lighttick-ai-runner.ts";
import { LightTickNotificationService } from "./modules/lighttick/lighttick-notifications.ts";
import type { LightTickRepository } from "./modules/lighttick/lighttick.repository.ts";
import { createLightTickRuntime, type LightTickRuntime } from "./modules/lighttick/lighttick-runtime.ts";
import { LightTickJobService, LightTickWorker, LIGHTTICK_JOB_NAMES } from "./modules/lighttick/lighttick-worker.ts";
import type { LLMManager } from "./services/llm-manager.ts";
import type { NotificationService } from "./services/notification.service.ts";
import type { AppAiRoutingConfigService } from "./services/app-ai-routing-config.service.ts";
import type { AuthService } from "./modules/auth/auth.service.ts";
import type { AppRegistryService } from "./modules/app-registry/app-registry.service.ts";
import type { KVManager } from "./infrastructure/kv/kv-manager.ts";
import { LightTickGuestIdentityService } from "./modules/lighttick/lighttick-guest-identity.service.ts";
import { LightTickAccountUpgradeService } from "./modules/lighttick/lighttick-account-upgrade.service.ts";
import { randomId } from "./shared/utils.ts";
import { InMemoryLightTickRepository } from "./testing/in-memory-lighttick-repository.ts";
import type { AnalyticsService } from "./modules/analytics/analytics.service.ts";
import { LightTickAnalyticsService } from "./modules/lighttick/lighttick-analytics.ts";

export function resolveApplicationLightTickRepository(database: ApplicationDatabase, override?: LightTickRepository) {
  const repository=override ?? (database instanceof PostgresDatabase
    ? database.getLightTickRepository()
    : new InMemoryLightTickRepository());
  if(database instanceof InMemoryDatabase)database.bindLightTickRepository(repository);return repository;
}

export function createApplicationLightTickRuntime(repository: LightTickRepository, queue: JobQueue) {
  const runtime = createLightTickRuntime(repository);
  runtime.jobs = new LightTickJobService(scopeQueue(queue,()=>runtime.scopePolicy.assertFull()), repository);
  return runtime;
}

export function attachApplicationLightTickAccount(input: { runtime: LightTickRuntime; database: ApplicationDatabase;
  kv: KVManager; appRegistry: AppRegistryService; auth: AuthService; repository: LightTickRepository }) {
  input.runtime.guestIdentity = new LightTickGuestIdentityService(input.database, input.kv, input.appRegistry, input.auth, input.repository);
  input.runtime.accountUpgrade = new LightTickAccountUpgradeService(input.database, input.auth, input.repository);
}

export function attachApplicationLightTickAnalytics(runtime: LightTickRuntime, analytics: AnalyticsService) {
  runtime.analytics = new LightTickAnalyticsService(analytics);
}

export function attachApplicationLightTickWorkers(input: { lighttickEnabled: boolean; runtime: LightTickRuntime; repository: LightTickRepository;
  queue: JobQueue; llmManager: LLMManager; notificationService: NotificationService; database: ApplicationDatabase;
  storageService: StorageService; fileStore: PersistentFileStore;
 appConfigService:VersionedAppConfigService;kvManager:KVManager;
  secretReferenceResolver: import("./services/secret-reference-resolver.ts").SecretReferenceResolver;
  appAiRoutingConfigService: AppAiRoutingConfigService }) {
  input.runtime.scopePolicy = new LightTickScopePolicy(() => input.appConfigService.getRecord("lighttick", "admin.delivery_config"));
  const queue = scopeQueue(input.queue,()=>input.runtime.scopePolicy.assertFull());
  const isActiveOwner = async (owner: import("./modules/lighttick/lighttick.types.ts").LightTickOwner) => {
    const member = await input.database.findAppUser(owner.appId, owner.userId);
    const user = await input.database.findUserById(owner.userId);
    return member?.status === "ACTIVE" && user?.status === "ACTIVE";
  };
  const authorizeOwner=async(owner:import("./modules/lighttick/lighttick.types.ts").LightTickOwner)=>{
    if (!await isActiveOwner(owner)) throw new ApplicationError(403,'APP_SCOPE_FORBIDDEN','The LightTick account is no longer active.');
    await input.runtime.scopePolicy.assertFull();
  };
  const githubKeys=new GitHubKeyResolver(input.kvManager);
  const github=new GitHubService(input.repository,new AesGcmPayloadCryptoService(githubKeys),()=>githubKeys.ensure(),queue);
  input.runtime.github=github;
  const managedRepository = new ManagedRepositorySettings(input.kvManager);
  input.runtime.managedRepository = managedRepository;
  if (input.lighttickEnabled && input.runtime.nativeLearning.enabled) {
    const archives = new ManagedContentArchive(input.repository, managedRepository, authorizeOwner);
    input.runtime.managedContentArchive = archives;
    input.runtime.nativeLearning.managedPublication = async (owner, kind, source, content) => {
      if (!await input.runtime.guestIdentity?.getActive(owner.userId))
        await archives.enqueue(owner, kind, source, content);
    };
  }
  const personalKeys=new PersonalModelKeyResolver(input.kvManager);
  const personal=new PersonalModelService(input.repository,new AesGcmPayloadCryptoService(personalKeys),()=>personalKeys.ensure(),queue);
  const personalLlm=new PersonalModelDispatcher(personal,input.llmManager,undefined,undefined,undefined,input.database.llmObservabilityStore);
  input.runtime.personalModel=personal;input.runtime.personalModelDispatcher=personalLlm;
  input.runtime.householdFinanceReview = async (owner, kind, codes) => {
    const { LIGHTTICK_SCENE_PROMPTS } = await import("./modules/lighttick/ai/lighttick-ai-scenes.ts");
    const route = await input.appAiRoutingConfigService.resolveLightTickScene("household_finance_review");
    const system = LIGHTTICK_SCENE_PROMPTS.household_finance_review;
    const user = JSON.stringify({ kind, codes });
    const maxTokens = Math.min(160, route.maxOutputTokens);
    const promptBudget = Buffer.byteLength(system + user) + 64;
    const inputRate = route.costUsdPerMillionInputTokens;
    const outputRate = route.costUsdPerMillionOutputTokens;
    if (inputRate === undefined || outputRate === undefined || route.maxEstimatedCostUsd <= 0 ||
      promptBudget + maxTokens > route.maxContextTokens ||
      (promptBudget * inputRate + maxTokens * outputRate) / 1_000_000 > route.maxEstimatedCostUsd) return [];
    const response = await input.llmManager.complete({
      modelKey: route.modelAlias,
      messages: [
        { role: "system", content: system },
        { role: "user", content: user },
      ],
      maxTokens,
      temperature: 0,
      usageOwner: owner,
      signal: AbortSignal.timeout(Math.min(8000, route.timeoutMs)),
      providerOptions: { response_format: { type: "json_object" }, enable_thinking: false },
    });
    if (response.text.length > 4_096 || (response.finishReason && response.finishReason !== "stop")) return [];
    const value: unknown = JSON.parse(response.text);
    if (!value || typeof value !== "object" || Object.keys(value).length !== 1 || !("ordered_codes" in value)) return [];
    return Array.isArray(value.ordered_codes) ? value.ordered_codes : [];
  };
  // 阅读发现与课程参考共用既有搜索配置及凭证。
  const resolveSearchAccess = async () => {
    const raw = await input.appConfigService.getValue("lighttick", READING_DISCOVERY_CONFIG_KEY);
    const config = raw ? parseReadingDiscoveryConfig(JSON.parse(raw)) : defaultReadingDiscoveryConfig;
    if (!config.enabled) return undefined;
    try {
      const key = await input.secretReferenceResolver.resolveString(config.secretRef);
      return key.trim() ? { config, key } : undefined;
    } catch { return undefined; }
  };
  input.runtime.readingDiscovery = new ReadingDiscoveryService(personalLlm,
    () => input.appAiRoutingConfigService.resolveLightTickScene("reading_discovery"), resolveSearchAccess);
  input.runtime.readingTranslation = new ReadingTranslationService(input.repository, personalLlm,
    () => input.appAiRoutingConfigService.resolveLightTickScene("reading_guide"), authorizeOwner);
  const readingWork = new ReadingWorkService(input.repository, queue);
  input.runtime.readingWork = readingWork;
  const reading = new ReadingWorkRunner(readingWork, personalLlm, fetchReadingSource, authorizeOwner,
    scene => input.appAiRoutingConfigService.resolveLightTickScene(scene));
  const portfolio=new PortfolioService(input.repository,queue);input.runtime.portfolio=portfolio;
  const strategies=new StrategyService(input.repository,queue);input.runtime.strategies=strategies;
  const observations=new ObservationWorkService(input.repository,queue);input.runtime.observations=observations;
  const screening=new ScreeningService(input.repository,queue);input.runtime.screening=screening;
  const researchAI=new ResearchAIService(input.repository,queue);input.runtime.researchAI=researchAI;
  const market=new MarketWorkService(input.repository,queue);
  const policy=new MarketPolicyService(input.appConfigService,input.kvManager);
  input.runtime.marketWork=market;input.runtime.marketPolicy=policy;
  const ledger=new InvestmentLedgerService(input.repository,queue);
  input.runtime.investmentLedger=ledger;
  const work=new LearningWorkService(
    new LearningRouteService(input.runtime.nativeLearning), queue, () => input.runtime.planningEnabled,
    () => input.runtime.planningEnabled && process.env.LIGHTTICK_MANUAL_PLANNING_ENABLED !== "0",
    new CourseReferenceSearch(resolveSearchAccess),
  );
  input.runtime.learningWork=work;
  input.runtime.resolveAiScene = scene => input.appAiRoutingConfigService.resolveLightTickScene(scene);
  const learning=new LearningWorkRunner(work,personalLlm,{
    readFile:(o,key)=>input.storageService.readOwnerText(input.fileStore,o,key),
    writeFile:(o,id,name,content)=>input.storageService.storeOwnerText(input.fileStore,o,name,content,id),
    fetchUrl:fetchLearningSource,
  },async owner=>{
    const member=await input.database.findAppUser(owner.appId,owner.userId),user=await input.database.findUserById(owner.userId);
    if(member?.status!=='ACTIVE'||user?.status!=='ACTIVE')throw new ApplicationError(403,'APP_SCOPE_FORBIDDEN','The LightTick account is no longer active.');
    await input.runtime.scopePolicy.assertFull();
  },scene=>input.appAiRoutingConfigService.resolveLightTickScene(scene));
  input.runtime.worker = new LightTickWorker(new LightTickAiRunner(input.repository, personalLlm, undefined,
    scene => input.appAiRoutingConfigService.resolveLightTickScene(scene), authorizeOwner, async scene => {
      const { features } = buildLightTickPublicConfiguration(input.lighttickEnabled,
        await input.runtime.scopePolicy.record(), undefined, input.runtime.planningEnabled);
      return scene === annualDraftScene ? annualDraftFlagsEnabled(features) : input.runtime.planningEnabled && features.ai_coach;
    }),
    async job => {if(job.name===LIGHTTICK_JOB_NAMES.aiRun||job.name===LIGHTTICK_JOB_NAMES.retry)await new LightTickPlanningService(input.repository).failRun({appId:"lighttick",userId:String(job.payload.user_id)},String(job.payload.run_id));},learning,new InvestmentLedgerRunner(ledger,authorizeOwner),new MarketWorkRunner(market,new DailyMarketAdapter(s=>policy.policy(s)),authorizeOwner),new PersonalModelTestRunner(personal,personalLlm,authorizeOwner),new GitHubTestRunner(github,authorizeOwner),new ResearchAIRunner(researchAI,personalLlm,authorizeOwner),new ScreeningRunner(screening,authorizeOwner),new ObservationRunner(observations,authorizeOwner),new StrategyRunner(strategies,authorizeOwner),new PortfolioRunner(portfolio,authorizeOwner),()=>input.runtime.scopePolicy.current(), reading);
  const configuration = async () => buildLightTickPublicConfiguration(input.lighttickEnabled, await input.runtime.scopePolicy.record());
  const continuation = new LearningContinuationService({
    repository: input.repository, native: () => input.runtime.nativeLearning, tasks: () => input.runtime.tasks,
    authorizeOwner: isActiveOwner, available: async () => (await configuration()).enabled,
    notifications: () => input.runtime.notifications,
    notificationsEnabled: async () => (await configuration()).features.notifications,
  });
  input.runtime.learningContinuation = continuation;
  input.runtime.planningRoutines = new PlanningRoutineRunner(input.repository, async () =>
    buildLightTickPublicConfiguration(input.lighttickEnabled, await input.runtime.scopePolicy.record(),
      undefined, input.runtime.planningEnabled).features.conversational_planning, isActiveOwner);
  input.runtime.notifications = new LightTickNotificationService(input.repository, input.queue,
    { dispatch: async request => await input.notificationService.dispatchPush(request) },
    async (payload, error) => await input.database.insertFailedEvent({ id: randomId("failed_event"), appId: "lighttick",
      eventType: "lighttick.notification.send", payload,
      errorMessage: error instanceof Error ? error.message : "LightTick notification enqueue failed",
      retryCount: 0, nextRetryAt: new Date(Date.now() + 60_000).toISOString(), createdAt: new Date().toISOString() }),
    undefined, input.runtime.analytics, (owner, task) => continuation.canDeliver(owner, task));
}
