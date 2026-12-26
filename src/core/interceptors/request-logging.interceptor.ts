import { StructuredLogger } from "../../infrastructure/logging/pino-logger.module.ts";
import type { HttpRequest, HttpResponse } from "../../shared/types.ts";
import { initializeRequestDiagnostics } from "./request-diagnostics.ts";

/**
 * RequestLoggingInterceptor formats request completion logs in the JSON shape described by the doc.
 */
export class RequestLoggingInterceptor {
  private readonly healthLogIntervalMs: number;
  private lastHealthSuccessLogAt = 0;

  constructor(
    private readonly logger: StructuredLogger,
    options: {
      now?: () => number;
      healthLogIntervalMs?: number;
    } = {},
  ) {
    this.now = options.now ?? (() => Date.now());
    this.healthLogIntervalMs = options.healthLogIntervalMs ?? 20 * 60 * 1000;
  }

  private readonly now: () => number;

  log(request: HttpRequest, response: HttpResponse<unknown>, latencyMs: number, error?: unknown): void {
    if (this.shouldSkipHealthSuccessLog(request, response, error)) {
      return;
    }

    initializeRequestDiagnostics(request);
    const diagnostic = request.diagnostics!;
    const rawAppId =
      request.auth?.appId ?? diagnostic.verifiedAppId ??
      request.query?.appId ??
      (request.body &&
      typeof request.body === "object" &&
      !Array.isArray(request.body) &&
      typeof request.body.appId === "string"
        ? request.body.appId
        : undefined) ?? diagnostic.clientAppId;
    const appId = typeof rawAppId === "string" && /^[A-Za-z0-9_-]{1,80}$/.test(rawAppId) ? rawAppId : undefined;

    const failed = Boolean(error) || diagnostic.businessError !== undefined || response.statusCode >= 400 || diagnostic.outcome !== undefined && diagnostic.outcome !== "finished";
    const message = failed ? "request failed" : "request completed";
    const uid = request.auth?.userId ?? diagnostic.verifiedUid;
    const level = response.statusCode >= 500 ? "error" : "info";
    const code = diagnostic.reason ?? diagnostic.businessError ?? response.body?.code;
    const reason = failed ? (code && code !== "OK" && /^[A-Z][A-Z0-9_]{0,79}$/.test(code) ? code : "SYS_INTERNAL_ERROR") : null;
    this.logger[level](message, {
      requestId: request.requestId,
      appId,
      userId: uid,
      uid: uid ?? null,
      did: diagnostic.did ?? null,
      clientUidHint: diagnostic.clientUidHint ?? null,
      clientUidMatches: uid && diagnostic.clientUidHint ? uid === diagnostic.clientUidHint : null,
      clientRequestId: diagnostic.clientRequestId ?? null,
      clientAppId: diagnostic.clientAppId ?? null,
      platform: diagnostic.platform ?? null,
      appVersion: diagnostic.appVersion ?? null,
      locale: diagnostic.locale ?? null,
      region: diagnostic.region ?? null,
      countryCode: diagnostic.countryCode ?? null,
      refreshAttemptAlias: diagnostic.refreshAttemptAlias ?? null,
      credentialRecordAlias: diagnostic.credentialRecordAlias ?? null,
      issuedCredentialRecordAlias: diagnostic.issuedCredentialRecordAlias ?? null,
      method: request.method,
      outcome: (diagnostic.outcome ?? "finished") === "finished" && diagnostic.businessError ? "business_error" : diagnostic.outcome ?? "finished",
      reason,
      path: request.path,
      statusCode: response.statusCode,
      latencyMs,
      error: reason ?? undefined,
    });
  }

  private shouldSkipHealthSuccessLog(
    request: HttpRequest,
    response: HttpResponse<unknown>,
    error?: unknown,
  ): boolean {
    if (request.method !== "GET" || request.path != "/api/health" || error || response.statusCode !== 200) {
      return false;
    }

    const now = this.now();
    if (this.lastHealthSuccessLogAt === 0 || now - this.lastHealthSuccessLogAt >= this.healthLogIntervalMs) {
      this.lastHealthSuccessLogAt = now;
      return false;
    }

    return true;
  }
}
