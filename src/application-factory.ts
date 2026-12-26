import { attachLightTickBackups } from "./application-lighttick-backups.ts";
import { CompactionCounters } from "./modules/ops/compaction-counters.ts";
import { AuthIdentityDirectory } from "./modules/auth/identity/auth-identity-directory.ts";
import { InvitationRedeemLimiter } from "./modules/ai-novel/invitations/invitation-redeem-limiter.ts";
import { AiNovelInvitationService } from "./modules/ai-novel/invitations/invitation-service.ts";
import { createIdentityAuthRuntime } from "./modules/auth/identity/identity-auth-runtime.ts";
import { configureGenerationAlerts } from "./services/empty-generation-alert.ts";
import { createFeishuServices } from "./application-feishu-services.ts";
import { createWebSearchService } from "./modules/ai-novel/search/search-factory.ts";
import { createApplicationVerificationServices } from "./application-verification-services.ts";
import { createApplicationInfrastructure } from './application-infrastructure.ts';

import { billingDeploymentEnvironment } from "./modules/billing/billing-environment.ts";
import { AppContextResolver } from "./core/context/app-context.resolver.ts";
import { HttpExceptionFilter } from "./core/filters/http-exception.filter.ts";
import { AppAccessGuard } from "./core/guards/app-access.guard.ts";
import { AuthGuard } from "./core/guards/auth.guard.ts";
import { RbacGuard } from "./core/guards/rbac.guard.ts";
import { AuditInterceptor } from "./core/interceptors/audit.interceptor.ts";
import { RequestLoggingInterceptor } from "./core/interceptors/request-logging.interceptor.ts";
import { ValidationPipe } from "./core/pipes/validation.pipe.ts";

import { buildDefaultSeed } from "./infrastructure/database/prisma/default-seed.ts";
import { PersistentFileStore } from "./infrastructure/files/persistent-file-store.ts";
import { StorageService } from "./infrastructure/files/storage.service.ts";

import { StructuredLogger } from "./infrastructure/logging/pino-logger.module.ts";
import { createLocalRunFileLogSink } from "./infrastructure/logging/local-run-file-log-sink.ts";

import { AdminConsoleService } from "./modules/admin/admin-console.service.ts";
import { AdminAiNovelModelHealthService } from "./modules/admin/admin-ai-novel-model-health.service.ts";
import { AiNovelDebugTraceService } from "./modules/ai-novel/ai-novel-debug-trace.service.ts";
import { AiNovelLlmService } from "./modules/ai-novel/ai-novel-llm.service.ts";
import { AiNovelConversationRecordService } from "./modules/ai-novel/ai-novel-conversation-record.service.ts";
import { AiNovelCreditsService } from "./modules/ai-novel/credits/ai-novel-credits.service.ts";
import { AiNovelRequestConcurrency } from "./modules/ai-novel/credits/ai-novel-request-concurrency.ts";
import { createCreditsMembershipReader } from "./modules/ai-novel/credits/credits-membership-reader.ts";
import { AiNovelCreditsRequestFlow } from "./modules/ai-novel/credits/ai-novel-credits-request-flow.ts";
import { AiNovelSkillRepository } from "./modules/ai-novel/ai-novel-skill-repository.ts";
import { AiNovelSkillService } from "./modules/ai-novel/ai-novel-skill.service.ts";
import { AiNovelModelSelectionConfigService } from "./modules/ai-novel/ai-novel-model-selection-config.service.ts";
import { AiNovelModelPointPricingConfigService } from "./modules/ai-novel/ai-novel-model-point-pricing-config.service.ts";
import { AnalyticsService } from "./modules/analytics/analytics.service.ts";
import { AppRegistryService } from "./modules/app-registry/app-registry.service.ts";
import { AuthService } from "./modules/auth/auth.service.ts";
import { DevelopmentPasswordHasher } from "./modules/auth/password-hasher.ts";
import { QrLoginService } from "./modules/auth/qr-login.service.ts";
import { TokenService } from "./modules/auth/token.service.ts";
import { RbacService } from "./modules/iam/rbac.service.ts";
import { UserService } from "./modules/user/user.service.ts";
import { createBodyLogServices } from "./application-bodylog-services.ts";
import { AdminSensitiveOperationService } from "./services/admin-sensitive-operation.service.ts";
import { AiOutputReportingService } from "./services/ai-output-reporting.service.ts";
import { AesGcmPayloadCryptoService, CompositeAesGcmEncryptionKeyResolver, StaticAesGcmEncryptionKeyResolver } from "./services/aes-gcm-payload-crypto.service.ts";
import { AppAiRoutingConfigService } from "./services/app-ai-routing-config.service.ts";
import { AppI18nConfigService } from "./services/app-i18n-config.service.ts";
import { AppLogSecretService } from "./services/app-log-secret.service.ts";
import { AppRemoteLogPullService } from "./services/app-remote-log-pull.service.ts";
import { ClientLogUploadService } from "./services/client-log-upload.service.ts";
import { CommonAuthRateLimitConfigService } from "./services/common-auth-rate-limit-config.service.ts";
import { CommonContentSafetyConfigService } from "./services/common-content-safety-config.service.ts";
import { CommonEmailConfigService } from "./services/common-email-config.service.ts";
import { CommonGetuiGyConfigService } from "./services/common-getui-gy-config.service.ts";
import { CommonLlmConfigService } from "./services/common-llm-config.service.ts";
import { CommonPasswordConfigService } from "./services/common-password-config.service.ts";
import { CommonReleaseUpdateConfigService } from "./services/common-release-update-config.service.ts";
import { CommonSmsConfigService } from "./services/common-sms-config.service.ts";
import { CommonTestAccountService } from "./services/common-test-account.service.ts";
import { JevContentSafetyClient } from "./services/jev-content-safety-client.ts";
import { createOpenRouterTransparentProxyFetch } from "./services/openrouter-transparent-proxy.ts";
import { ContentSafetyCounters } from "./services/content-safety-counters.ts";
import { ContentSafetyService } from "./services/content-safety.service.ts";
import { FeedbackConversationService } from "./services/feedback-conversation.service.ts";
import { FeedbackReplyLimiter } from "./services/feedback-reply-limiter.ts";
import { FeedbackService } from "./services/feedback.service.ts";
import { GetuiGyOneClickLoginService } from "./services/getui-gy-one-click-login.service.ts";
import { I18nService } from "./services/i18n.service.ts";
import { LlmHealthService } from "./services/llm-health.service.ts";
import { LlmMetricsService } from "./services/llm-metrics.service.ts";
import { LlmModelHealthService } from "./services/llm-model-health.service.ts";
import { LlmObservabilityRetentionService } from "./services/llm-observability-retention.service.ts";
import { LlmEmailAlertService } from "./services/llm-email-alert.service.ts";
import { LlmRouteCircuitBreakerService } from "./services/llm-route-circuit-breaker.service.ts";

import { AdminSessionStore } from "./services/admin-session-store.ts";
import { PasswordManager } from "./services/password-manager.ts";
import { PublicApiMessageService } from "./services/public-api-message.service.ts";
import { RefreshTokenStore } from "./services/refresh-token-store.ts";
import { HttpGeoResolver, NoopGeoResolver, RequestEmailContextService } from "./services/request-email-context.service.ts";
import { RequestLocaleService } from "./services/request-locale.service.ts";
import { SecretReferenceResolver } from "./services/secret-reference-resolver.ts";
import { SmsVerificationCleanupService } from "./services/sms-verification-cleanup.service.ts";
import { SmsVerificationRecordService } from "./services/sms-verification-record.service.ts";
import { TencentSesEmailCallbackService } from "./services/tencent-ses-email-callback.service.ts";
import { VersionedAppConfigService } from "./services/versioned-app-config.service.ts";
import { createApplicationBillingService } from "./application-billing-runtime.ts";
import { BackendApplication } from "./app/backend-application.ts";
import { createApplicationAiRuntime } from "./application-ai-runtime.ts";
import { resolveRuntimeLlmProviderKeys } from "./application-llm-provider-keys.ts";
import { initializeApplicationConfigs } from "./application-startup-config.ts";
import { createApplicationTelemetryGateway } from "./application-telemetry-runtime.ts";
import { resolveAccessTokenSecrets, resolveAdminBasicAuth, resolveRefreshCookieSameSite, resolveSecureRefreshCookie } from "./application-auth-runtime-config.ts";
import { resolveFrogSleepEnabled } from "./application-frogsleep-runtime-config.ts";
import { resolveLightTickEnabled, resolveLightTickSeedEnabled } from "./application-lighttick-runtime-config.ts";
import { attachApplicationLightTickAccount, attachApplicationLightTickAnalytics, attachApplicationLightTickWorkers, createApplicationLightTickRuntime } from "./application-lighttick-services.ts";
import { createFrogSleepWorkerServices } from "./application-frogsleep-worker-services.ts";
import type { CreateApplicationOptions } from "./application-options.ts";
import { resolvePublicSmsTestBypass } from "./application-public-sms-runtime-config.ts";
export async function createApplication(options: CreateApplicationOptions = {}) {
  const passwordHasher = new DevelopmentPasswordHasher();
  const yaoheziEnabled = options.yaoheziEnabled ?? process.env.YAOHEZI_ENABLED?.trim().toLowerCase() === "true";
  const frogsleepEnabled = resolveFrogSleepEnabled(options); const lighttickEnabled = resolveLightTickEnabled(options);
  const lighttickSeedEnabled = resolveLightTickSeedEnabled(options, lighttickEnabled);
  const baseSeed = options.seed ?? buildDefaultSeed(passwordHasher, { includeFrogSleep: frogsleepEnabled, includeLightTick: lighttickSeedEnabled, includeYaohezi: yaoheziEnabled });
  const {kvManager,managedStateStore,seed,database,lighttickRepository,cache,queue}=await createApplicationInfrastructure(options,baseSeed);
  const lighttickRuntime = createApplicationLightTickRuntime(lighttickRepository, queue);
  const localRunFileLogSink = createLocalRunFileLogSink({
    service: options.serviceName ?? "api",
  });
  const logger = new StructuredLogger(options.serviceName ?? "api", {
    emitToConsole: options.emitLogs ?? false,
    sinks: localRunFileLogSink ? [localRunFileLogSink.sink] : [],
  });
  const telemetryGateway = createApplicationTelemetryGateway(options, logger);
  if (localRunFileLogSink) {
    logger.info("local run file logging enabled", {
      runId: localRunFileLogSink.runId,
      logDirectory: localRunFileLogSink.directory,
      logFile: localRunFileLogSink.currentPath,
    });
  }
  const appConfigService = new VersionedAppConfigService(
    database,
    cache,
    kvManager,
  );
  const appI18nConfigService = new AppI18nConfigService(appConfigService);
  const appAiRoutingConfigService = new AppAiRoutingConfigService(appConfigService);
  const passwordManager = new PasswordManager(kvManager);
  const adminSessionStore = new AdminSessionStore(kvManager);
  const refreshTokenStore = new RefreshTokenStore(kvManager);
  const smsVerificationRecordService = new SmsVerificationRecordService(
    database,
  );
  const smsVerificationCleanupService = new SmsVerificationCleanupService(
    database,
    kvManager,
  );
  const commonPasswordConfigService = new CommonPasswordConfigService(
    passwordManager,
  );
  const tencentSesEmailCallbackService = new TencentSesEmailCallbackService(
    database,
    commonPasswordConfigService,
  );
  const secretReferenceResolver = new SecretReferenceResolver(
    commonPasswordConfigService,
  );
  const commonEmailConfigService = new CommonEmailConfigService(
    appConfigService,
    commonPasswordConfigService,
    logger,
  );
  const commonSmsConfigService = new CommonSmsConfigService(
    appConfigService,
    commonPasswordConfigService,
    logger,
  );
  const commonAuthRateLimitConfigService = new CommonAuthRateLimitConfigService(
    appConfigService,
  );
  const commonTestAccountService = new CommonTestAccountService(
    database,
    kvManager,
    appConfigService,
    options.registrationCodeGenerator,
    async () => await managedStateStore.save(database),
  );
  const aiNovelBillingService = createApplicationBillingService(database, appConfigService, options, logger, commonTestAccountService);
  const commonGetuiGyConfigService = new CommonGetuiGyConfigService(
    appConfigService,
  );
  const commonLlmConfigService = new CommonLlmConfigService(
    appConfigService,
    secretReferenceResolver,
  );
  const commonContentSafetyConfigService = new CommonContentSafetyConfigService(
    appConfigService,
  );
  const commonReleaseUpdateConfigService = new CommonReleaseUpdateConfigService(
    appConfigService,
  );
  const appLogSecretService = new AppLogSecretService(database, kvManager);
  const logEncryptionKeyResolver =
    options.logEncryptionKeyResolver ??
    new CompositeAesGcmEncryptionKeyResolver([
      new StaticAesGcmEncryptionKeyResolver(options.logEncryptionKeys),
      appLogSecretService,
    ]);
  const aiPayloadCryptoService = new AesGcmPayloadCryptoService(
    logEncryptionKeyResolver,
  );
  const appRemoteLogPullService = new AppRemoteLogPullService(
    appConfigService,
    database,
    appLogSecretService,
  );
  await initializeApplicationConfigs({
    database,
    managedStateStore,
    appConfigService,
    appLogSecretService,
    appRemoteLogPullService,
    commonGetuiGyConfigService,
    commonLlmConfigService,
    commonPasswordConfigService,
    commonReleaseUpdateConfigService,
  });
  const runtimeLlmProviderKeys = resolveRuntimeLlmProviderKeys(options);
  const llmRouteCircuitBreaker = new LlmRouteCircuitBreakerService(kvManager, { logger });
  const llmHealthService = new LlmHealthService(
    database.llmObservabilityStore,
    runtimeLlmProviderKeys,
    llmRouteCircuitBreaker,
  );
  const llmMetricsService = new LlmMetricsService(database.llmObservabilityStore, llmHealthService, logger);
  const llmModelHealthService = new LlmModelHealthService(commonLlmConfigService, llmHealthService);
  const aiNovelModelPointPricingConfigService = new AiNovelModelPointPricingConfigService(
    appConfigService,
    commonLlmConfigService,
    logger,
  );
  const aiNovelModelSelectionConfigService = new AiNovelModelSelectionConfigService(
    appConfigService,
    commonLlmConfigService,
    llmModelHealthService,
    logger,
    aiNovelModelPointPricingConfigService,
  );
  const llmObservabilityRetentionService = new LlmObservabilityRetentionService(database.llmObservabilityStore, kvManager);
  const appRegistryService = new AppRegistryService(database, appConfigService);
  const userService = new UserService(database);
  const accessTokenSecrets = resolveAccessTokenSecrets(options);
  const tokenService = new TokenService(accessTokenSecrets.current, {
    previousSecrets: accessTokenSecrets.previous,
  });
  const { registrationEmailSender, smsVerificationSender, captchaVerificationService, emailTestSendService } =
    await createApplicationVerificationServices({
      options,
      kvManager,
      commonPasswordConfigService,
      commonEmailConfigService,
      commonSmsConfigService,
    });
  const llmEmailAlertService = new LlmEmailAlertService(
    database.llmObservabilityStore,
    kvManager,
    commonLlmConfigService,
    llmRouteCircuitBreaker,
    logger,
  );
  const adminSensitiveOperationService = new AdminSensitiveOperationService(
    kvManager,
    options.adminSensitiveOperation,
  );
  const geoResolver =
    options.geoResolver ??
    (process.env.GEO_RESOLVER_URL?.trim()
      ? new HttpGeoResolver(
          {
            baseUrl: process.env.GEO_RESOLVER_URL,
            token: process.env.GEO_RESOLVER_TOKEN,
            timeoutMs: Number(process.env.GEO_RESOLVER_TIMEOUT_MS ?? 1500),
          },
          cache,
        )
      : new NoopGeoResolver());
  const requestEmailContextService = new RequestEmailContextService(
    geoResolver,
  );
  const requestLocaleService = new RequestLocaleService();
  const publicApiMessageService = new PublicApiMessageService(
    requestLocaleService,
  );
  const i18nService = new I18nService(
    appI18nConfigService,
    requestLocaleService,
  );
  const authService = new AuthService(
    database,
    kvManager,
    userService,
    appRegistryService,
    passwordHasher,
    tokenService,
    refreshTokenStore,
    commonAuthRateLimitConfigService,
    registrationEmailSender,
    smsVerificationSender,
    smsVerificationRecordService,
    commonTestAccountService,
    options.registrationCodeGenerator,
    resolveSecureRefreshCookie(options),
    resolveRefreshCookieSameSite(options),
    resolvePublicSmsTestBypass(options),
  ); attachApplicationLightTickAccount({ runtime: lighttickRuntime, database, kv: kvManager, appRegistry: appRegistryService, auth: authService, repository: lighttickRepository });
  const qrLoginService = new QrLoginService(
    cache,
    appRegistryService,
    userService,
    authService,
  );
  const getuiGyOneClickLoginService = new GetuiGyOneClickLoginService(
    commonGetuiGyConfigService,
  );
  const analyticsService = new AnalyticsService(database, appRegistryService); attachApplicationLightTickAnalytics(lighttickRuntime, analyticsService);
  const {
    aiNovelStatisticsService,
    embeddingManager,
    llmManager,
    llmSmokeTestService,
    llmRouteCircuitRecoveryService,
  } = createApplicationAiRuntime({
    database,
    commonLlmConfigService,
    aiNovelModelPointPricingConfigService,
    commonPasswordConfigService,
    llmHealthService,
    llmMetricsService,
    kvManager,
    llmRouteCircuitBreaker,
    logger,
    llmProviders: options.llmProviders,
    embeddingProviders: options.embeddingProviders,
  });
  const aiNovelDebugTraceService = new AiNovelDebugTraceService(
    options.aiNovelDebugTraceRoot,
  );
  const aiNovelSkillService = new AiNovelSkillService(
    new AiNovelSkillRepository(options.aiNovelSkillRoot),
  );
  const aiNovelConversationRecordService = new AiNovelConversationRecordService(database);
  const aiNovelRequestConcurrency = new AiNovelRequestConcurrency();
  const aiNovelCreditsService = new AiNovelCreditsService(database.aiNovelCreditsStore,
    createCreditsMembershipReader(aiNovelBillingService), logger, undefined, aiNovelRequestConcurrency);
  const aiNovelCreditsFlow = new AiNovelCreditsRequestFlow(
    aiNovelCreditsService,
    aiNovelConversationRecordService,
    async () => (await aiNovelModelSelectionConfigService.getAutoFree()).active,
    () => aiNovelModelSelectionConfigService.getImportParallelBatches(),
  );
  const adminConsoleService = new AdminConsoleService(
    database,
    appConfigService,
    appI18nConfigService,
    appAiRoutingConfigService,
    aiNovelModelSelectionConfigService,
    aiNovelModelPointPricingConfigService,
    appRemoteLogPullService,
    appLogSecretService,
    commonEmailConfigService,
    commonSmsConfigService,
    commonAuthRateLimitConfigService,
    commonGetuiGyConfigService,
    commonLlmConfigService,
    commonContentSafetyConfigService,
    commonReleaseUpdateConfigService,
    commonPasswordConfigService,
    emailTestSendService,
    llmHealthService,
    llmMetricsService,
    new AdminAiNovelModelHealthService(llmMetricsService, llmModelHealthService),
    llmSmokeTestService,
    refreshTokenStore,
    smsVerificationRecordService,
    managedStateStore,
    aiNovelConversationRecordService,
    llmRouteCircuitBreaker,
  );
  const rbacService = new RbacService(database);
  const contentSafetyService = new ContentSafetyService(
    commonContentSafetyConfigService,
    llmManager,
    commonPasswordConfigService,
    database,
    logger,
    undefined,
    new ContentSafetyCounters(kvManager, logger),
    new JevContentSafetyClient(commonLlmConfigService, createOpenRouterTransparentProxyFetch({
      resolveConfig: async () => (await commonLlmConfigService.getCurrentConfig()).openRouter,
      resolveSecret: async key => commonPasswordConfigService.getValue(key),
    })),
  );
  const aiNovelLlmService = new AiNovelLlmService(
    aiNovelCreditsFlow,
    llmManager,
    embeddingManager,
    aiNovelModelSelectionConfigService,
    logger,
    contentSafetyService,
    aiNovelConversationRecordService,
    createWebSearchService({ appConfigService, secrets: secretReferenceResolver, kv: kvManager, credits: aiNovelCreditsService,
      safety: contentSafetyService, safetyConfig: commonContentSafetyConfigService, logger }),
    new CompactionCounters(kvManager, logger),
    database.aiNovelInvitationStore
      ? new AiNovelInvitationService(database, database.aiNovelInvitationStore, appConfigService, aiNovelCreditsService,
        new AuthIdentityDirectory(database), new InvitationRedeemLimiter(kvManager), logger)
      : undefined,
  );
  const storageService = new StorageService(database);
  const persistentFileStore = new PersistentFileStore(options.fileStorageRoot);
  attachLightTickBackups(lighttickRuntime, [accessTokenSecrets.current, ...accessTokenSecrets.previous],
    storageService, persistentFileStore);
  const feedbackConversationService = new FeedbackConversationService(
    database, persistentFileStore, new FeedbackReplyLimiter(kvManager), logger,
  );
  const feedbackService = new FeedbackService(
    database,
    persistentFileStore,
    (feedback) => llmEmailAlertService.sendAiNovelFeedbackAlert(feedback),
    appRemoteLogPullService,
  );
  const aiOutputReportingService = new AiOutputReportingService(database, aiPayloadCryptoService, appLogSecretService);
  const clientLogUploadService = new ClientLogUploadService(
    database,
    logEncryptionKeyResolver,
    appRemoteLogPullService,
    {
      fileStore: persistentFileStore,
    },
  );
  const {
    notificationService,
    buddyNotificationWorkerService,
    buddyInvitationEmailWorkerService,
    buddyMilestoneReportService,
    failedEventRetryService,
  } = createFrogSleepWorkerServices({
    database,
    queue,
    logger,
    commonEmailConfigService,
    registrationEmailSender,
  });
  attachApplicationLightTickWorkers({ lighttickEnabled, appConfigService,kvManager,runtime: lighttickRuntime, repository: lighttickRepository, queue, llmManager, notificationService, database, appAiRoutingConfigService, storageService, fileStore:persistentFileStore, secretReferenceResolver });
  const { bodyLogProfileService, bodyLogSocialService, bodyLogLeaderboardService, bodyLogInvitationService, bodyLogChallengeService, bodyLogBuddyService, bodyLogGroupService, bodyLogWorkerService, bodyLogGrowthService, bodyLogNotificationService, bodyLogFeatureFlagService, bodyLogAdminService } = createBodyLogServices({ database, contentSafetyService, notificationService, logger });
  const apps = await database.listApps();
  const appContextResolver = new AppContextResolver(new Map(apps.filter((item) => item.apiDomain).map((item) => [item.apiDomain as string, item.id])));
  const authGuard = new AuthGuard(tokenService);
  const appAccessGuard = new AppAccessGuard();
  const rbacGuard = new RbacGuard(rbacService);
  const validationPipe = new ValidationPipe();
  const auditInterceptor = new AuditInterceptor(database);
  const requestLoggingInterceptor = new RequestLoggingInterceptor(logger);
  const httpExceptionFilter = new HttpExceptionFilter(publicApiMessageService);
  const adminBasicAuth = resolveAdminBasicAuth(options);
  const app = new BackendApplication(
    database,
    authService,
    getuiGyOneClickLoginService,
    commonGetuiGyConfigService,
    qrLoginService,
    analyticsService,
    adminConsoleService,
    appRegistryService,
    userService,
    appAiRoutingConfigService,
    adminBasicAuth,
    adminSessionStore,
    appLogSecretService,
    adminSensitiveOperationService,
    llmManager,
    embeddingManager,
    contentSafetyService,
    bodyLogProfileService,
    bodyLogSocialService,
    bodyLogLeaderboardService,
    bodyLogInvitationService,
    bodyLogChallengeService,
    bodyLogBuddyService,
    bodyLogGroupService,
    bodyLogWorkerService,
    bodyLogGrowthService,
    bodyLogNotificationService,
    bodyLogFeatureFlagService,
    bodyLogAdminService,
    llmSmokeTestService,
    aiNovelDebugTraceService,
    aiNovelSkillService,
    aiNovelLlmService,
    aiPayloadCryptoService,
    storageService,
    clientLogUploadService,
    notificationService,
    failedEventRetryService,
    requestEmailContextService,
    requestLocaleService,
    publicApiMessageService,
    tencentSesEmailCallbackService,
    feedbackService,
    feedbackConversationService,
    aiNovelStatisticsService,
    aiOutputReportingService,
    logger,
    auditInterceptor,
    requestLoggingInterceptor,
    httpExceptionFilter,
    appContextResolver,
    authGuard,
    appAccessGuard,
    rbacGuard,
    validationPipe,
    commonTestAccountService,
    kvManager,
    aiNovelBillingService,
    frogsleepEnabled,
    lighttickEnabled, lighttickRuntime, options.appEnvironment ?? billingDeploymentEnvironment(),
    yaoheziEnabled,
    options.yaoheziHealthEnabled ?? process.env.YAOHEZI_HEALTH_DEVICES_ENABLED?.trim().toLowerCase() === "true",
  );
  const feishuServices = createFeishuServices(kvManager, commonPasswordConfigService, appConfigService, commonLlmConfigService, secretReferenceResolver, logger, fetch, [options.accessTokenSecret?.trim() || process.env.AUTH_ACCESS_TOKEN_SECRET?.trim() || "", ...accessTokenSecrets.previous].filter(Boolean));
  app.identityAuth = createIdentityAuthRuntime({ database, emailContext: requestEmailContextService, kv: kvManager, registry: appRegistryService,
    auth: authService, hasher: passwordHasher, logger, rateLimits: commonAuthRateLimitConfigService,
    passwords: commonPasswordConfigService, emailSender: registrationEmailSender,
    smsSender: smsVerificationSender, smsRecords: smsVerificationRecordService,
    codeGenerator: options.registrationCodeGenerator, overrides: options.identityAuth });
  if (["online", "production"].includes(options.appEnvironment ?? billingDeploymentEnvironment())) {
    configureGenerationAlerts(feishuServices.client, logger);
  }
  app.feishuServices = feishuServices;
  app.analyticsService = analyticsService;
  return {
    app,
    telemetryGateway,
    database,
    cache,
    queue,
    logger,
    passwordHasher,
    services: {
      feishuServices,
      appConfigService,
      appI18nConfigService,
      appRemoteLogPullService,
      kvManager,
      passwordManager,
      adminSessionStore,
      refreshTokenStore,
      commonPasswordConfigService,
      commonEmailConfigService,
      commonSmsConfigService,
      commonAuthRateLimitConfigService,
      commonTestAccountService,
      commonGetuiGyConfigService,
      commonLlmConfigService,
      commonContentSafetyConfigService,
      commonReleaseUpdateConfigService,
      appLogSecretService,
      adminSensitiveOperationService,
      appRegistryService,
      emailTestSendService,
      userService,
      appAiRoutingConfigService,
      aiNovelModelSelectionConfigService,
      aiNovelModelPointPricingConfigService,
      tokenService,
      authService,
      getuiGyOneClickLoginService,
      qrLoginService,
      analyticsService,
      aiNovelBillingService,
      adminConsoleService,
      llmManager,
      embeddingManager,
      contentSafetyService,
      llmHealthService,
      llmMetricsService,
      llmObservabilityRetentionService,
      llmEmailAlertService,
      llmRouteCircuitBreaker,
      llmRouteCircuitRecoveryService,
      llmSmokeTestService,
      aiNovelDebugTraceService,
      aiNovelSkillService,
      aiNovelLlmService,
      rbacService,
      storageService,
      clientLogUploadService,
      notificationService,
      buddyNotificationWorkerService,
      buddyInvitationEmailWorkerService,
      buddyMilestoneReportService,
      bodyLogWorkerService,
      bodyLogBuddyService,
      bodyLogGroupService,
      bodyLogGrowthService,
      bodyLogNotificationService,
      bodyLogFeatureFlagService,
      failedEventRetryService,
      tencentSesEmailCallbackService,
      feedbackService,
      aiNovelStatisticsService,
      smsVerificationSender,
      smsVerificationCleanupService,
      captchaVerificationService,
      requestEmailContextService,
      requestLocaleService,
      publicApiMessageService,
      i18nService,
      appContextResolver,
      authGuard,
      appAccessGuard,
      rbacGuard,
      lighttickRepository, lighttickRuntime,
    },
    close: async () => {
      await feishuServices.manualLogins.close();
      await queue.close?.();
      await database.close();
    },
  };
}
