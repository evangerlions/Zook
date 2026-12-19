import { syncAction, handleCloudSync } from "./ainovel-sync.ts";
import { ownsIdentityAuthTransaction } from "./identity-auth-routes.ts";
import { usesScopedRequestTransactions } from "./scoped-request-transactions.ts";
import { isOpsPath, tryHandleOpsRoutes } from "./ops-routes.ts";
import { tryHandleFeishuIntegrationRoutes, isFeishuIntegrationPath } from "./feishu-integration-routes.ts";
import { tryHandleAdminBillingAccountRoutes } from "./admin-billing-account-routes.ts";
import {tryHandleNativeLearningRoutes} from "./lighttick-native-learning-routes.ts";
import {tryHandleRecordTransferRoutes} from './lighttick-record-transfer-routes.ts';
import {tryHandleLightTickActionRoutes} from './lighttick-action-routes.ts';
import { tryHandleYaoheziV1Routes, ownsYaoheziHealthTransaction } from "./yaohezi-v1-routes.ts";
import { ownsPrivateSleepTransaction } from "./frogsleep-private-data-routes.ts";
import { isAuthCodeDeliveryRequest } from "./auth-code-delivery-paths.ts";

import { billingRequestEnvironment, billingDeploymentEnvironment, inBillingEnvironment } from "../modules/billing/billing-environment.ts";
import { bindBillingResponseEnvironment } from "../modules/billing/billing-response-environment.ts";
import { isAppleSandboxCandidate } from "../modules/billing/apple-sandbox-access.ts";
import { tryHandleLightTickPlanningRoutes } from "./lighttick-planning-routes.ts";
import { tryHandleLightTickCaseRoutes, tryHandleLightTickCaseModeration } from "./lighttick-case-routes.ts";
import { AppContextResolver } from "../core/context/app-context.resolver.ts";
import { HttpExceptionFilter } from "../core/filters/http-exception.filter.ts";
import { AppAccessGuard } from "../core/guards/app-access.guard.ts";
import { AuthGuard } from "../core/guards/auth.guard.ts";
import { RbacGuard } from "../core/guards/rbac.guard.ts";
import { AuditInterceptor } from "../core/interceptors/audit.interceptor.ts";
import { RequestLoggingInterceptor } from "../core/interceptors/request-logging.interceptor.ts";
import { ValidationPipe } from "../core/pipes/validation.pipe.ts";
import { ApplicationDatabase } from "../infrastructure/database/application-database.ts";
import { KVManager } from "../infrastructure/kv/kv-manager.ts";
import { AdminConsoleService } from "../modules/admin/admin-console.service.ts";
import { AiNovelDebugTraceService } from "../modules/ai-novel/ai-novel-debug-trace.service.ts";
import { AiNovelLlmService } from "../modules/ai-novel/ai-novel-llm.service.ts";
import { AiNovelSkillService } from "../modules/ai-novel/ai-novel-skill.service.ts";
import { AppRegistryService } from "../modules/app-registry/app-registry.service.ts";
import { AuthService } from "../modules/auth/auth.service.ts";
import { QrLoginService } from "../modules/auth/qr-login.service.ts";
import { UserService } from "../modules/user/user.service.ts";
import { AnalyticsService } from "../modules/analytics/analytics.service.ts";
import { AppAiRoutingConfigService } from "../services/app-ai-routing-config.service.ts";
import { AppLogSecretService } from "../services/app-log-secret.service.ts";
import { AppRemoteLogPullService } from "../services/app-remote-log-pull.service.ts";
import { AdminSensitiveOperationService } from "../services/admin-sensitive-operation.service.ts";
import { AiNovelStatisticsService } from "../services/ai-novel-statistics.service.ts";
import { AiOutputReportingService } from "../services/ai-output-reporting.service.ts";
import { AesGcmPayloadCryptoService } from "../services/aes-gcm-payload-crypto.service.ts";
import { ClientLogUploadService } from "../services/client-log-upload.service.ts";
import { ContentSafetyService } from "../services/content-safety.service.ts";
import { EmbeddingManager } from "../services/embedding-manager.ts";
import { FailedEventRetryService } from "../services/failed-event-retry.service.ts";
import type { FeedbackConversationService } from "../services/feedback-conversation.service.ts";
import { FeedbackService } from "../services/feedback.service.ts";
import { GetuiGyOneClickLoginService } from "../services/getui-gy-one-click-login.service.ts";
import { LlmSmokeTestService } from "../services/llm-smoke-test.service.ts";
import { LLMManager } from "../services/llm-manager.ts";
import { NotificationService } from "../services/notification.service.ts";
import { AdminSessionStore } from "../services/admin-session-store.ts";
import { CommonTestAccountService } from "../services/common-test-account.service.ts";
import type { CommonGetuiGyConfigService } from "../services/common-getui-gy-config.service.ts";
import { PublicApiMessageService } from "../services/public-api-message.service.ts";
import { RequestEmailContextService } from "../services/request-email-context.service.ts";
import { RequestLocaleService } from "../services/request-locale.service.ts";
import { StorageService } from "../infrastructure/files/storage.service.ts";
import { StructuredLogger } from "../infrastructure/logging/pino-logger.module.ts";
import { TencentSesEmailCallbackService } from "../services/tencent-ses-email-callback.service.ts";
import { ApplicationError } from "../shared/errors.ts";
import type { HttpRequest, HttpResponse } from "../shared/types.ts";
import { parseCookies, randomId } from "../shared/utils.ts";
import { BackendRouteContext, type ResolvedAdminBasicAuth } from "./backend-route-context.ts";
import { tryHandleAdminRoutes } from "./admin-routes.ts";
import { tryHandleAiNovelRoutes } from "./ai-novel-routes.ts";
import { tryHandleFileNotificationRoutes } from "./file-notification-routes.ts";
import { tryHandleFeedbackRoutes } from "./feedback-routes.ts";
import { tryHandleAiOutputReportingRoutes } from "./ai-output-reporting-routes.ts";
import { tryHandleFrogSleepV1Routes } from "./frogsleep-v1-routes.ts";
import { tryHandleLogRoutes } from "./log-routes.ts";
import { tryHandlePublicAuthRoutes } from "./public-auth-routes.ts";
import { tryHandleTencentSesEmailCallbackRoutes } from "./tencent-ses-email-callback-routes.ts";
import { tryHandleBodyLogV1Routes } from "./bodylog-v1-routes.ts";
import type { BodyLogProfileService } from "../modules/bodylog/bodylog-profile.service.ts";
import type { BodyLogSocialService } from "../modules/bodylog/bodylog-social.service.ts";
import type { BodyLogLeaderboardService } from "../modules/bodylog/bodylog-leaderboard.service.ts";
import type { BodyLogInvitationService } from "../modules/bodylog/bodylog-invitation.service.ts";
import type { BodyLogChallengeService } from "../modules/bodylog/bodylog-challenge.service.ts";
import type { BodyLogBuddyService } from "../modules/bodylog/bodylog-buddy.service.ts";
import type { BodyLogGroupService } from "../modules/bodylog/bodylog-group.service.ts";
import type { BodyLogWorkerService } from "../modules/bodylog/bodylog-worker.service.ts";
import type { BodyLogGrowthService } from "../modules/bodylog/bodylog-growth.service.ts";
import type { BodyLogNotificationService } from "../modules/bodylog/bodylog-notification.service.ts";
import type { BodyLogFeatureFlagService } from "../modules/bodylog/bodylog-feature-flag.service.ts";
import type { BodyLogAdminService } from "../modules/bodylog/bodylog-admin.service.ts";
import { tryHandleBodyLogAssociationRoutes } from "./bodylog-association-routes.ts";
import { tryHandleLightTickV1Routes } from "./lighttick-v1-routes.ts";
import { tryHandleLightTickPhase2Routes } from "./lighttick-phase2-routes.ts";
import { tryHandleLightTickGrowthRoutes } from "./lighttick-growth-routes.ts";
import { tryHandleLightTickReadingRoutes } from "./lighttick-reading-routes.ts";
import type { LightTickRuntime } from "../modules/lighttick/lighttick-runtime.ts";
import { tryHandleLightTickAdminRoutes } from "./lighttick-admin-routes.ts";
import { AiNovelBillingService } from "../services/ainovel-billing.service.ts";
import { tryHandleBodyLogManagementRoutes } from "./bodylog-admin-routes.ts";

const DEFAULT_RUNTIME_VERSION = "0.1.0";

function resolveRuntimeVersion(rawVersion = process.env.APP_VERSION): string {
  const normalized = rawVersion?.trim();
  return normalized || DEFAULT_RUNTIME_VERSION;
}

function isRevenueCatBillingRequest(method: string, path: string): boolean {
  return method === "POST" && (
    path === "/api/v1/ai_novel/billing/sync" ||
    path === "/api/v1/ai_novel/billing/webhooks/revenuecat"
  );
}

/**
 * BackendApplication wires the documented modules into a minimal executable runtime.
 */
export class BackendApplication extends BackendRouteContext {
  constructor(
    private readonly database: ApplicationDatabase,
    private readonly authService: AuthService,
    private readonly getuiGyOneClickLoginService: GetuiGyOneClickLoginService,
    private readonly commonGetuiGyConfigService: CommonGetuiGyConfigService,
    private readonly qrLoginService: QrLoginService,
    private readonly analyticsService: AnalyticsService,
    private readonly adminConsoleService: AdminConsoleService,
    private readonly appRegistryService: AppRegistryService,
    private readonly userService: UserService,
    private readonly appAiRoutingConfigService: AppAiRoutingConfigService,
    private readonly adminBasicAuth: ResolvedAdminBasicAuth | null,
    private readonly adminSessionStore: AdminSessionStore,
    private readonly appLogSecretService: AppLogSecretService,
    adminSensitiveOperationService: AdminSensitiveOperationService,
    private readonly llmManager: LLMManager,
    private readonly embeddingManager: EmbeddingManager,
    private readonly contentSafetyService: ContentSafetyService,
    private readonly bodyLogProfileService: BodyLogProfileService,
    private readonly bodyLogSocialService: BodyLogSocialService,
    private readonly bodyLogLeaderboardService: BodyLogLeaderboardService,
    private readonly bodyLogInvitationService: BodyLogInvitationService,
    private readonly bodyLogChallengeService: BodyLogChallengeService,
    private readonly bodyLogBuddyService: BodyLogBuddyService,
    private readonly bodyLogGroupService: BodyLogGroupService,
    private readonly bodyLogWorkerService: BodyLogWorkerService,
    private readonly bodyLogGrowthService: BodyLogGrowthService,
    private readonly bodyLogNotificationService: BodyLogNotificationService,
    private readonly bodyLogFeatureFlagService: BodyLogFeatureFlagService,
    private readonly bodyLogAdminService: BodyLogAdminService,
    private readonly llmSmokeTestService: LlmSmokeTestService,
    readonly aiNovelDebugTraceService: AiNovelDebugTraceService,
    private readonly aiNovelSkillService: AiNovelSkillService,
    private readonly aiNovelLlmService: AiNovelLlmService,
    private readonly aiPayloadCryptoService: AesGcmPayloadCryptoService,
    private readonly storageService: StorageService,
    private readonly clientLogUploadService: ClientLogUploadService,
    private readonly notificationService: NotificationService,
    private readonly failedEventRetryService: FailedEventRetryService,
    private readonly requestEmailContextService: RequestEmailContextService,
    private readonly requestLocaleService: RequestLocaleService,
    publicApiMessageService: PublicApiMessageService,
    private readonly tencentSesEmailCallbackService: TencentSesEmailCallbackService,
    private readonly feedbackService: FeedbackService,
    feedbackConversationService: FeedbackConversationService,
    private readonly aiNovelStatisticsService: AiNovelStatisticsService,
    private readonly aiOutputReportingService: AiOutputReportingService,
    private readonly logger: StructuredLogger,
    private readonly auditInterceptor: AuditInterceptor,
    private readonly requestLoggingInterceptor: RequestLoggingInterceptor,
    private readonly httpExceptionFilter: HttpExceptionFilter,
    private readonly appContextResolver: AppContextResolver,
    private readonly authGuard: AuthGuard,
    private readonly appAccessGuard: AppAccessGuard,
    private readonly rbacGuard: RbacGuard,
    private readonly validationPipe: ValidationPipe,
    private readonly commonTestAccountService: CommonTestAccountService,
    private readonly kvManager: KVManager,
    private readonly aiNovelBillingService: AiNovelBillingService,
    private readonly frogsleepEnabled = false,
    private readonly lighttickEnabled = false,
    private readonly lighttickRuntime?: LightTickRuntime,
    private readonly billingDeployment = billingDeploymentEnvironment(),
    private readonly yaoheziEnabled = false,
    private readonly yaoheziHealthEnabled = false,
  ) {
    super(
      database,
      authService,
      userService,
      appRegistryService,
      adminBasicAuth,
      adminSessionStore,
      publicApiMessageService,
      tencentSesEmailCallbackService,
      feedbackService,
      feedbackConversationService,
      notificationService,
      aiNovelStatisticsService,
      aiOutputReportingService,
      appContextResolver,
      authGuard,
      appAccessGuard,
      validationPipe,
      commonTestAccountService,
      kvManager,
      auditInterceptor,
      adminSensitiveOperationService,
      aiNovelBillingService,
    );
    this.aiNovelInvitationService = aiNovelLlmService.invitations;
    this.aiNovelWebSearchService = aiNovelLlmService.webSearch;
    this.resolveNetworkCountry = (request) =>
      requestEmailContextService.resolveNetworkCountry(request);
  }

  async handle(request: HttpRequest): Promise<HttpResponse<unknown>> {
    request.requestId ??= randomId("req");
    request.cookies ??= parseCookies(request.headers.cookie);
    const execute = async () => {
      request.adminSession = await this.resolveAdminSession(request);
      let environment = billingRequestEnvironment(request, this.billingDeployment);
      if (environment === "production" && isAppleSandboxCandidate(request, this.billingDeployment)) {
        const auth = await this.authenticateProductRequest(request, "ai_novel");
        environment = await this.aiNovelBillingService.appleSandbox.environment(auth.userId);
      }
      const response = await inBillingEnvironment(environment, () => this.dispatch(request));
      return bindBillingResponseEnvironment(response, environment);
    };
    const startedAt = Date.now();
    try {
      const ownsTransaction = ownsIdentityAuthTransaction(request.path) || isFeishuIntegrationPath(request.path) || ownsYaoheziHealthTransaction(request,this.yaoheziEnabled && this.yaoheziHealthEnabled) ||
        isAuthCodeDeliveryRequest(request) || isRevenueCatBillingRequest(request.method, request.path) ||
        usesScopedRequestTransactions(request) ||
        isOpsPath(request.path) ||
        (request.method === "GET" && request.path === "/api/health") ||
        (this.frogsleepEnabled && ownsPrivateSleepTransaction(request));
      const response = ownsTransaction ? await execute() : await this.database.withExclusiveSession(execute);
      this.requestLoggingInterceptor.log(request, response, Date.now() - startedAt);
      return response;
    } catch (error) {
      const response = this.httpExceptionFilter.catch(error, request, request.requestId);
      this.requestLoggingInterceptor.log(request, response, Date.now() - startedAt, error);
      return response;
    }
  }

  get runtimeServices() {
    return {
      authService: this.authService,
      getuiGyOneClickLoginService: this.getuiGyOneClickLoginService,
      qrLoginService: this.qrLoginService,
      analyticsService: this.analyticsService,
      adminConsoleService: this.adminConsoleService,
      userService: this.userService,
      appAiRoutingConfigService: this.appAiRoutingConfigService,
      appLogSecretService: this.appLogSecretService,
      adminSensitiveOperationService: this.adminSensitiveOperationService,
      llmManager: this.llmManager,
      embeddingManager: this.embeddingManager,
      llmSmokeTestService: this.llmSmokeTestService,
      aiNovelDebugTraceService: this.aiNovelDebugTraceService,
      aiNovelSkillService: this.aiNovelSkillService,
      aiNovelLlmService: this.aiNovelLlmService,
      aiPayloadCryptoService: this.aiPayloadCryptoService,
      storageService: this.storageService,
      clientLogUploadService: this.clientLogUploadService,
      notificationService: this.notificationService,
      failedEventRetryService: this.failedEventRetryService,
      tencentSesEmailCallbackService: this.tencentSesEmailCallbackService,
      feedbackService: this.feedbackService,
      aiNovelStatisticsService: this.aiNovelStatisticsService,
      aiOutputReportingService: this.aiOutputReportingService,
    };
  }

  private async dispatch(request: HttpRequest): Promise<HttpResponse<unknown>> {
    const opsResponse = await tryHandleOpsRoutes(this, request);
    if (opsResponse) return opsResponse;
    const feishuResponse = await tryHandleFeishuIntegrationRoutes(this, request);
    if (feishuResponse) return feishuResponse;
    const balanceResponse = await tryHandleAdminBillingAccountRoutes(this, request);
    if (balanceResponse) return balanceResponse;
    const associationResponse = tryHandleBodyLogAssociationRoutes(request);
    if (associationResponse) {
      return associationResponse;
    }
    if (request.method === "GET" && request.path === "/api/health") {
      return this.ok(
        { status: "ok", version: resolveRuntimeVersion() },
        request.requestId as string,
      );
    }

    const yaoheziResponse = await tryHandleYaoheziV1Routes(this, this.yaoheziEnabled, request, this.yaoheziHealthEnabled);
    if (yaoheziResponse) return yaoheziResponse;
    const caseModeration = await tryHandleLightTickCaseModeration(this, this.lighttickEnabled, this.lighttickRuntime, request);
    if (caseModeration) return caseModeration;
    const lightTickAdminResponse = await tryHandleLightTickAdminRoutes(this, this.lighttickEnabled, this.lighttickRuntime, request);
    if (lightTickAdminResponse) return lightTickAdminResponse;
    const bodyLogAdminResponse = await tryHandleBodyLogManagementRoutes(this, true, this.bodyLogAdminService, request);
    if (bodyLogAdminResponse) return bodyLogAdminResponse;
    const adminResponse = await tryHandleAdminRoutes.call(this, request);
    if (adminResponse) {
      return adminResponse;
    }

    const publicAuthResponse = await tryHandlePublicAuthRoutes.call(this, request);
    if (publicAuthResponse) {
      return publicAuthResponse;
    }

    const bodyLogResponse = await tryHandleBodyLogV1Routes(
      this,
      this.bodyLogProfileService,
      this.bodyLogSocialService,
      this.bodyLogLeaderboardService,
      this.bodyLogInvitationService,
      this.bodyLogChallengeService,
      this.bodyLogBuddyService,
      this.bodyLogGroupService,
      this.bodyLogGrowthService,
      this.bodyLogNotificationService,
      this.bodyLogFeatureFlagService,
      request,
    );
    if (bodyLogResponse) {
      return bodyLogResponse;
    }

    const tencentSesEmailCallbackResponse = await tryHandleTencentSesEmailCallbackRoutes.call(this, request);
    if (tencentSesEmailCallbackResponse) {
      return tencentSesEmailCallbackResponse;
    }

    const fileNotificationResponse = await tryHandleFileNotificationRoutes.call(this, request);
    if (fileNotificationResponse) {
      return fileNotificationResponse;
    }

    const feedbackResponse = await tryHandleFeedbackRoutes.call(this, request);
    if (feedbackResponse) {
      return feedbackResponse;
    }

    const aiOutputReportingResponse =
      await tryHandleAiOutputReportingRoutes.call(this, request);
    if (aiOutputReportingResponse) {
      return aiOutputReportingResponse;
    }

    const sync = syncAction(request);
    if (sync) {
      const { userId } = await this.authenticateProductRequest(request, "ai_novel");
      const region = await this.resolveAccountRegion(request, "ai_novel", userId);
      const data = await handleCloudSync(this.database, this.aiNovelBillingService, this.logger, request, userId, region, sync);
      return this.ok(data, request.requestId as string);
    }
    const aiNovelResponse = await tryHandleAiNovelRoutes.call(this, request);
    if (aiNovelResponse) {
      return aiNovelResponse;
    }

    const logResponse = await tryHandleLogRoutes.call(this, request);
    if (logResponse) {
      return logResponse;
    }

    if (this.frogsleepEnabled) {
      const frogSleepResponse = await tryHandleFrogSleepV1Routes.call(this, request);
      if (frogSleepResponse) {
        return frogSleepResponse;
      }
    }

    const recordTransferResponse=await tryHandleRecordTransferRoutes(this,this.lighttickEnabled,this.lighttickRuntime,request);
    if(recordTransferResponse)return recordTransferResponse;
    const learningResponse=await tryHandleNativeLearningRoutes(this,this.lighttickEnabled,this.lighttickRuntime,request);
    if(learningResponse)return learningResponse;
    const actionResponse=await tryHandleLightTickActionRoutes(this,this.lighttickEnabled,this.lighttickRuntime,request);
    if(actionResponse)return actionResponse;
    const caseResponse = await tryHandleLightTickCaseRoutes(this, this.lighttickEnabled, this.lighttickRuntime, request);
    if (caseResponse) return caseResponse;
    const planningResponse = await tryHandleLightTickPlanningRoutes(this,this.lighttickEnabled,this.lighttickRuntime,request);
    if (planningResponse) return planningResponse;
    const lightTickResponse = await tryHandleLightTickV1Routes(
      this,
      this.lighttickEnabled,
      this.lighttickRuntime,
      request,
    );
    if (lightTickResponse) {
      return lightTickResponse;
    }

    const lightTickPhase2Response = await tryHandleLightTickPhase2Routes(
      this,
      this.lighttickEnabled,
      this.lighttickRuntime,
      request,
    );
    if (lightTickPhase2Response) {
      return lightTickPhase2Response;
    }

    const lightTickGrowthResponse = await tryHandleLightTickGrowthRoutes(
      this,
      this.lighttickEnabled,
      this.lighttickRuntime,
      request,
    );
    if (lightTickGrowthResponse) {
      return lightTickGrowthResponse;
    }

    const lightTickReadingResponse = await tryHandleLightTickReadingRoutes(
      this,
      this.lighttickEnabled,
      this.lighttickRuntime,
      request,
    );
    if (lightTickReadingResponse) {
      return lightTickReadingResponse;
    }

    throw new ApplicationError(404, "REQ_ROUTE_NOT_FOUND", "Route not found.");
  }





}
