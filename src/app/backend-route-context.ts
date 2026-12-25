import { issuedRefreshRecordAlias } from "../modules/auth/auth-session-diagnostics.ts";
import { captureVerifiedIdentity } from "../core/interceptors/request-diagnostics.ts";
import { CompactionCounters } from "../modules/ops/compaction-counters.ts";
import type { AiNovelInvitationService } from "../modules/ai-novel/invitations/invitation-service.ts";
import type { WebSearchService } from "../modules/ai-novel/search/web-search.service.ts";
import { AiNovelCreditAdminService } from "../services/ai-novel-credit-admin.service.ts";
import { assertSleepGuestRequest } from "../modules/frogsleep/guest/guest-access.ts";
import { retryFrogSleepAdminNotification, type FrogSleepAdminRetryCommand } from "../modules/frogsleep/admin/frogsleep-admin-retry.ts";
import { AppContextResolver } from "../core/context/app-context.resolver.ts";
import { AppAccessGuard } from "../core/guards/app-access.guard.ts";
import { AuthGuard } from "../core/guards/auth.guard.ts";
import { ValidationPipe } from "../core/pipes/validation.pipe.ts";
import { ApplicationDatabase } from "../infrastructure/database/application-database.ts";
import {
  assertActiveProductOwner,
  parseBasicAuthorization,
  requireAdminSession,
  safeEqual,
} from "./backend-access-checks.ts";
import { KVManager } from "../infrastructure/kv/kv-manager.ts";
import { AuditInterceptor } from "../core/interceptors/audit.interceptor.ts";
import { parseClientAccountRegion } from "../modules/app-registry/account-region.ts";
import { resolveAccountRegionAccessPolicy } from "../modules/app-registry/account-region-access-policy.ts";
import { AppRegistryService } from "../modules/app-registry/app-registry.service.ts";
import { AuthService } from "../modules/auth/auth.service.ts";
import { UserService } from "../modules/user/user.service.ts";
import { AdminSessionStore } from "../services/admin-session-store.ts";
import { OpsSessions } from "../modules/ops/ops-sessions.ts";
import { enforceOpsScope, opsBearer } from "./ops-routes.ts";
import { AdminSensitiveOperationService } from "../services/admin-sensitive-operation.service.ts";
import { CommonTestAccountService } from "../services/common-test-account.service.ts";
import { NotificationService } from "../services/notification.service.ts";
import { AiNovelStatisticsService } from "../services/ai-novel-statistics.service.ts";
import { AiOutputReportingService } from "../services/ai-output-reporting.service.ts";
import { PublicApiMessageService } from "../services/public-api-message.service.ts";
import { TencentSesEmailCallbackService } from "../services/tencent-ses-email-callback.service.ts";
import type { FeedbackConversationService } from "../services/feedback-conversation.service.ts";
import { FeedbackService } from "../services/feedback.service.ts";
import { AiNovelBillingService } from "../services/ainovel-billing.service.ts";
import { BillingAdminService } from "../services/billing-admin.service.ts";
import { AiNovelUsageAdminService } from "../services/ai-novel-usage-admin.service.ts";
import { ApplicationError, isApplicationError } from "../shared/errors.ts";
import type { AccountRegion, AdminSessionRecord, AuthSuccessPayload, ClientType, HttpRequest, HttpResponse } from "../shared/types.ts";
import { getHeader } from "../shared/utils.ts";
import type { ErrorObject } from "ajv";

const ADMIN_SESSION_COOKIE_NAME = "adminSession";
const ADMIN_SESSION_TTL_MS = 14 * 24 * 60 * 60 * 1000;

export interface ResolvedAdminBasicAuth {
  username: string;
  password: string;
}

export class BackendRouteContext {
  public identityAuth?: import("../modules/auth/identity/identity-auth-runtime.ts").IdentityAuthRuntime;
  public aiNovelInvitationService?: AiNovelInvitationService;
  public aiNovelWebSearchService?: WebSearchService;
  resolveNetworkCountry: (request: HttpRequest) => Promise<string | undefined> =
    async () => undefined;
  feishuServices?: import("../application-feishu-services.ts").FeishuServices;
  analyticsService?: import("../modules/analytics/analytics.service.ts").AnalyticsService;
  public readonly billingAdminService: BillingAdminService;
  public readonly aiNovelCreditAdminService: AiNovelCreditAdminService;
  public readonly aiNovelUsageAdminService: AiNovelUsageAdminService;
  public readonly opsSessions: OpsSessions;

  constructor(
    protected readonly database: ApplicationDatabase,
    protected readonly authService: AuthService,
    protected readonly userService: UserService,
    protected readonly appRegistryService: AppRegistryService,
    protected readonly adminBasicAuth: ResolvedAdminBasicAuth | null,
    protected readonly adminSessionStore: AdminSessionStore,
    public readonly publicApiMessageService: PublicApiMessageService,
    protected readonly tencentSesEmailCallbackService: TencentSesEmailCallbackService,
    protected readonly feedbackService: FeedbackService,
    public readonly feedbackConversationService: FeedbackConversationService,
    protected readonly notificationService: NotificationService,
    protected readonly aiNovelStatisticsService: AiNovelStatisticsService,
    protected readonly aiOutputReportingService: AiOutputReportingService,
    protected readonly appContextResolver: AppContextResolver,
    protected readonly authGuard: AuthGuard,
    protected readonly appAccessGuard: AppAccessGuard,
    protected readonly validationPipe: ValidationPipe,
    protected readonly commonTestAccountService: CommonTestAccountService,
    protected readonly kvManager: KVManager,
    protected readonly routeAuditInterceptor: AuditInterceptor,
    protected readonly adminSensitiveOperationService: AdminSensitiveOperationService,
    protected readonly aiNovelBillingService: AiNovelBillingService,
  ) {
    this.opsSessions = new OpsSessions(kvManager);
    this.aiNovelCreditAdminService = new AiNovelCreditAdminService(database, aiNovelBillingService);
    this.billingAdminService = new BillingAdminService(database);
    this.aiNovelUsageAdminService = new AiNovelUsageAdminService(database.aiNovelCreditsStore);
  }

  public async authenticate(
    request: HttpRequest,
    options: { requireActiveMembership?: boolean } = {},
  ) {
    const auth = this.authGuard.canActivate(request);
    this.appContextResolver.resolvePostAuth(request, auth.appId);
    const explicitAppId = this.appContextResolver.extractExplicitAppId(request);
    if (explicitAppId) {
      this.appAccessGuard.assertScope(explicitAppId, auth.appId);
    }

    await this.authService.assertAccessTokenActive(auth);
    const user = await this.userService.getById(auth.userId);
    await assertSleepGuestRequest(this.database, user, auth.appId, request);

    if (options.requireActiveMembership !== false) {
      await this.appRegistryService.getAppOrThrow(auth.appId);
      await this.appRegistryService.ensureExistingMembership(
        auth.appId,
        auth.userId,
      );
      await this.resolveAccountRegion(request, auth.appId, auth.userId);
    }

    return auth;
  }

  public async authenticateProductRequest(
    request: HttpRequest,
    appId: string,
  ) {
    const auth = this.authGuard.canActivate(request);
    this.appContextResolver.resolvePostAuth(request, auth.appId);
    this.appAccessGuard.assertScope(appId, auth.appId);
    await this.authService.assertAccessTokenActive(auth);
    const user = await this.userService.getById(auth.userId);
    await assertSleepGuestRequest(this.database, user, auth.appId, request);
    await this.appRegistryService.getAppOrThrow(appId);
    await this.appRegistryService.ensureExistingMembership(appId, auth.userId);
    return auth;
  }

  public resolveRequestLocale(request: HttpRequest): string {
    return this.publicApiMessageService.resolveLocale(request);
  }

  public async assertActiveProductOwner(appId:string,userId:string):Promise<void> {
    await assertActiveProductOwner(this.database,appId,userId);
  }

  public authenticateAdmin(request: HttpRequest): string {
    if (request.adminSession) {
      return request.adminSession.username;
    }

    if (!this.adminBasicAuth) {
      throw new ApplicationError(
        401,
        "ADMIN_AUTH_REQUIRED",
        "Admin authentication is required.",
      );
    }

    const credentials = parseBasicAuthorization(request.headers.authorization);
    if (!credentials) {
      throw new ApplicationError(
        401,
        "ADMIN_AUTH_REQUIRED",
        "Admin authentication is required.",
      );
    }

    return this.validateAdminCredentials(
      credentials.username,
      credentials.password,
    );
  }

  public requireAdminSession(request: HttpRequest): AdminSessionRecord {
    return requireAdminSession(request);
  }

  public syncStorage(query: import("../modules/ai-novel/storage/report.ts").StorageQuery) { return this.database.syncStorage(query); }
  public getInvitationStore() { return this.database.aiNovelInvitationStore; }
  public getLlmToolUsageStore() { return this.database.llmToolUsage; }
  public getFrogSleepAdminStore() { return this.database.getFrogSleepAdminStore(); }
  public getYaoheziHealthStore() { return this.database.getYaoheziHealthStore(); }
  public getPersonalSyncRepository() { return this.database.getPersonalSyncRepository(); }
  public retryFrogSleepAdminNotification(command: FrogSleepAdminRetryCommand) {
    return retryFrogSleepAdminNotification(this.database, this.notificationService, command);
  }

  public async assertAdminSensitiveOperation(session: AdminSessionRecord, operation: string): Promise<void> {
    await this.adminSensitiveOperationService.assertGranted(session, operation);
  }

  public async recordRouteAudit(entry: Parameters<AuditInterceptor["record"]>[0]): Promise<void> {
    await this.routeAuditInterceptor.record(entry);
  }

  public async recordAdminMutationAudit(entry: Parameters<AuditInterceptor["record"]>[0]): Promise<void> {
    await this.recordRouteAudit(entry);
  }

  public async recordAdminReadAudit(adminUser: string, action: string, resourceType: string,
    resourceId: string, requestId?: string, privacy: "aggregates_only" | "metadata_only" = "aggregates_only"): Promise<void> {
    await this.routeAuditInterceptor.record({ appId: resourceId, actorUserId: adminUser, action, resourceType,
      resourceId, payload: { requestId, privacy } });
  }

  public async recordAdminBillingReadAudit(input: {
    adminUser: string;
    action: string;
    appId: string;
    resourceId: string;
    resourceOwnerUserId?: string;
    requestId?: string;
    filterNames?: string[];
  }): Promise<void> {
    await this.routeAuditInterceptor.record({
      appId: input.appId,
      actorUserId: input.adminUser,
      action: input.action,
      resourceType: "billing_order",
      resourceId: input.resourceId,
      resourceOwnerUserId: input.resourceOwnerUserId,
      payload: {
        requestId: input.requestId,
        filterNames: input.filterNames,
      },
    });
  }

  public validateAdminCredentials(username: string, password: string): string {
    if (!this.adminBasicAuth) {
      throw new ApplicationError(
        401,
        "ADMIN_AUTH_REQUIRED",
        "Admin authentication is required.",
      );
    }

    if (
      !safeEqual(username, this.adminBasicAuth.username) ||
      !safeEqual(password, this.adminBasicAuth.password)
    ) {
      throw new ApplicationError(
        401,
        "ADMIN_INVALID_CREDENTIAL",
        "Admin username or password is invalid.",
      );
    }

    return username;
  }

  public async resolveAdminSession(
    request: HttpRequest,
  ): Promise<AdminSessionRecord | null> {
    const bearer = opsBearer(request);
    if (bearer) {
      const session = await this.opsSessions.access(bearer);
      enforceOpsScope(session.opsRole, request);
      return session;
    }
    const sessionId = request.cookies?.[ADMIN_SESSION_COOKIE_NAME];
    if (!sessionId) {
      return null;
    }

    return (await this.adminSessionStore.get(sessionId)) ?? null;
  }

  public getClientType(body: Record<string, unknown>): ClientType {
    return body.clientType === "app" ? "app" : "web";
  }

  public compactionSummary() { return new CompactionCounters(this.kvManager).summary(); }
  public getOpsHealthStore() { return this.database.getOpsHealthStore(); }

  public requireValidPublicContract<T>(
    result:
      | { ok: true; data: T }
      | { ok: false; errors: string[]; details: ErrorObject[] },
    request?: HttpRequest,
  ): T {
    if (result.ok) {
      return result.data;
    }
    throw new ApplicationError(
      400,
      "REQ_INVALID_BODY",
      this.buildPublicContractValidationMessage(result.details, request),
      { errors: result.errors },
    );
  }

  public buildPublicContractValidationMessage(
    details: ErrorObject[],
    request?: HttpRequest,
  ): string {
    const first = details[0];
    if (!first) {
      return this.publicApiMessageService.format(
        "error.req.invalid_body",
        request,
      );
    }

    if (
      first.keyword === "format" &&
      first.params &&
      "format" in first.params
    ) {
      const format = String((first.params as { format?: string }).format ?? "");
      if (format === "email") {
        return this.publicApiMessageService.format(
          "error.req.invalid_email",
          request,
        );
      }
      if (format === "date-time") {
        return this.publicApiMessageService.format(
          "error.req.invalid_datetime",
          request,
        );
      }
    }

    if (
      first.keyword === "required" &&
      first.params &&
      "missingProperty" in first.params
    ) {
      const missing = String(
        (first.params as { missingProperty?: string }).missingProperty ?? "",
      );
      return this.publicApiMessageService.format(
        "error.req.missing_required",
        request,
        { field: missing },
      );
    }

    if (first.keyword === "enum") {
      return this.publicApiMessageService.format(
        "error.req.invalid_enum",
        request,
      );
    }

    return this.publicApiMessageService.format(
      "error.req.invalid_body",
      request,
    );
  }

  public async toAuthPayload(
    session: {
      userId: string;
      appId?: string;
      accessToken: string;
      refreshToken: string;
      expiresIn: number;
    },
    clientType: ClientType,
    request: HttpRequest,
    options: {
      appIdOverride?: string;
      revokeOnRegionDenied?: boolean;
      verifiedLogin?: boolean;
      afterRegionApproval?: () => Promise<void>;
      captureDiagnosticIdentity?: boolean;
    } = {},
  ): Promise<AuthSuccessPayload> {
    const appId = session.appId ?? options.appIdOverride;
    if (!appId) {
      throw new Error('Authenticated session is missing app scope.');
    }
    if (options.captureDiagnosticIdentity !== false) {
      captureVerifiedIdentity(request, session.userId, appId);
      request.diagnostics!.issuedCredentialRecordAlias = issuedRefreshRecordAlias(session);
    }
    let accountRegion: AccountRegion;
    try {
      accountRegion = await this.resolveAccountRegion(
        request,
        appId,
        session.userId,
        options.verifiedLogin,
      );
    } catch (error) {
      if (options.revokeOnRegionDenied !== false && isApplicationError(error) &&
          (error.code === "AUTH_LOGIN_FORBIDDEN" || error.code === "APP_MEMBER_DELETED")) {
        await this.authService.revokeIssuedSession(session.refreshToken);
      }
      throw error;
    }
    await options.afterRegionApproval?.();
    const user = await this.userService.getProfile(session.userId, appId, getHeader(request.headers, "x-identity-schema-version"));
    return clientType === "app"
      ? {
          accessToken: session.accessToken,
          accountRegion,
          expiresIn: session.expiresIn,
          refreshToken: session.refreshToken,
          user,
        }
      : {
          accessToken: session.accessToken,
          accountRegion,
          expiresIn: session.expiresIn,
          user,
        };
  }

  public async resolveAccountRegion(
    request: HttpRequest,
    appId: string,
    userId: string,
    verifiedLogin = false,
  ) {
    const regionHeader = getHeader(request.headers, "x-app-region");
    const clientRegion = parseClientAccountRegion(regionHeader);
    let membership = await this.appRegistryService.ensureExistingMembership(appId, userId, verifiedLogin);
    if (clientRegion && membership.accountRegion === "UNKNOWN") {
      membership = await this.finalizeAccountRegionWithAudit(request, appId, userId, clientRegion, verifiedLogin);
    }
    const accessPolicy = resolveAccountRegionAccessPolicy(
      getHeader(request.headers, "x-platform"),
      regionHeader,
    );
    if (
      accessPolicy &&
      membership.accountRegion !== "UNKNOWN" &&
      membership.accountRegion !== accessPolicy.productRegion
    ) {
      await this.routeAuditInterceptor.record({
        appId,
        actorUserId: userId,
        action: "auth.account_region_access.denied",
        resourceType: "app_user",
        resourceId: membership.id,
        resourceOwnerUserId: userId,
        payload: {
          accountRegion: membership.accountRegion,
          productRegion: accessPolicy.productRegion,
          platform: accessPolicy.platform,
          appVersion: getHeader(request.headers, "x-app-version"),
          requestId: request.requestId,
        },
      });
      throw new ApplicationError(
        403,
        "AUTH_LOGIN_FORBIDDEN",
        "This account cannot sign in here.",
        undefined,
        accessPolicy.platform === "web"
          ? { "Set-Cookie": this.authService.buildClearRefreshCookie() }
          : undefined,
      );
    }
    if (membership.status === "PENDING_DELETION" && verifiedLogin && appId === "ai_novel") {
      await this.appRegistryService.restoreAfterVerifiedLogin(userId);
    }
    return membership.accountRegion;
  }

  private async finalizeAccountRegionWithAudit(request: HttpRequest, appId: string, userId: string, region: "CN" | "GLOBAL", verifiedLogin: boolean) {
    return await this.database.withAppUserDataTransaction(appId, userId, async () => {
      const { membership, didFinalize } = await this.appRegistryService.finalizeAccountRegion(appId, userId, region, verifiedLogin);
      if (didFinalize) {
        await this.routeAuditInterceptor.record({
          appId,
          actorUserId: userId,
          action: "app_user.account_region.finalize",
          resourceType: "app_user",
          resourceId: membership.id,
          resourceOwnerUserId: userId,
          payload: {
            from: "UNKNOWN",
            to: membership.accountRegion,
            source: "x-app-region",
            platform: getHeader(request.headers, "x-platform"),
            appVersion: getHeader(request.headers, "x-app-version"),
            requestId: request.requestId,
          },
        });
      }
      return membership;
    });
  }

  public buildAuthHeaders(
    refreshToken: string,
    clientType: ClientType,
  ): Record<string, string> | undefined {
    const cookie = this.authService.buildRefreshCookie(
      refreshToken,
      clientType,
    );
    return cookie ? { "Set-Cookie": cookie } : undefined;
  }

  public buildAdminSessionHeaders(sessionId: string): Record<string, string> {
    return {
      "Set-Cookie": this.buildAdminSessionCookie(
        `${ADMIN_SESSION_COOKIE_NAME}=${encodeURIComponent(sessionId)}`,
      ),
    };
  }

  public buildAdminSessionClearHeaders(): Record<string, string> {
    return {
      "Set-Cookie": this.buildAdminSessionCookie(
        `${ADMIN_SESSION_COOKIE_NAME}=`,
        "Max-Age=0",
      ),
    };
  }

  public buildAdminSessionCookie(
    base: string,
    maxAgePart = `Max-Age=${Math.floor(ADMIN_SESSION_TTL_MS / 1000)}`,
  ): string {
    const parts = [
      base,
      "HttpOnly",
      "Path=/api/v1/admin",
      "SameSite=Lax",
      maxAgePart,
    ];

    if (this.shouldUseSecureAdminCookie()) {
      parts.push("Secure");
    }

    return parts.join("; ");
  }

  public shouldUseSecureAdminCookie(): boolean {
    if (process.env.ADMIN_SESSION_COOKIE_SECURE === "true") {
      return true;
    }

    if (process.env.ADMIN_SESSION_COOKIE_SECURE === "false") {
      return false;
    }

    return process.env.NODE_ENV === "production";
  }

  public requireHeader(request: HttpRequest, headerName: string): string {
    const value = getHeader(request.headers, headerName)?.trim();
    if (!value) {
      throw new ApplicationError(
        400,
        "REQ_INVALID_HEADER",
        `${headerName} header is required.`,
      );
    }

    return value;
  }

  public optionalIntegerHeader(
    request: HttpRequest,
    headerName: string,
  ): number | undefined {
    const rawValue = getHeader(request.headers, headerName)?.trim();
    if (!rawValue) {
      return undefined;
    }

    const value = Number(rawValue);
    if (!Number.isInteger(value) || value < 0) {
      throw new ApplicationError(
        400,
        "REQ_INVALID_HEADER",
        `${headerName} header must be a non-negative integer.`,
      );
    }

    return value;
  }

  public requireBinaryBody(body: unknown): Buffer {
    if (Buffer.isBuffer(body)) {
      return body;
    }

    if (body instanceof Uint8Array) {
      return Buffer.from(body);
    }

    if (body instanceof ArrayBuffer) {
      return Buffer.from(body);
    }

    throw new ApplicationError(
      400,
      "REQ_INVALID_BODY",
      "Request body must be binary.",
    );
  }

  public ok<T>(
    data: T,
    requestId: string,
    headers?: Record<string, string>,
  ): HttpResponse<T> {
    return {
      statusCode: 200,
      headers,
      body: {
        code: "OK",
        message: "success",
        data,
        requestId,
      },
    };
  }
}
