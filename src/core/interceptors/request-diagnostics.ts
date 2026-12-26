import { createHash } from "node:crypto";
import { getHeader, randomId } from "../../shared/utils.ts";
import type { HttpRequest, RequestDiagnostics } from "../../shared/types.ts";

// Keep original app-owned installation IDs internally; never use these hints
// for authorization and never copy these headers onto an upstream request.
function safe(value: string | undefined, pattern: RegExp): string | undefined {
  const text = value?.trim();
  return text && pattern.test(text) ? text : undefined;
}
const identifier = /^[A-Za-z0-9_-][A-Za-z0-9_.:-]{0,159}$/;
const installation = /^(?!rt_|sk-|\d+$)[A-Za-z0-9_-]{3,128}$/i;
const short = /^[A-Za-z0-9_-][A-Za-z0-9_.+-]{0,79}$/;

export function requestDiagnostics(headers: HttpRequest["headers"], transportOwned = false): RequestDiagnostics {
  const get = (name: string) => getHeader(headers, name);
  const attempt = safe(get("x-refresh-attempt"), /^[A-Za-z0-9_-]{43}$/);
  return {
    transportOwned,
    clientRequestId: safe(get("x-request-id"), identifier),
    did: safe(get("x-did"), installation),
    clientUidHint: safe(get("x-uid"), /^user_[A-Za-z0-9_-]{1,120}$/),
    clientAppId: safe(get("x-app-id"), short),
    platform: safe(get("x-platform"), short),
    appVersion: safe(get("x-app-version"), short),
    locale: safe(get("x-app-locale"), short),
    region: safe(get("x-app-region"), short),
    countryCode: safe(get("x-app-country-code"), /^[A-Za-z]{2}$/),
    refreshAttemptAlias: attempt ? createHash("sha256").update("refresh-attempt:").update(attempt).digest("hex").slice(0,24) : undefined,
  };
}

export function initializeRequestDiagnostics(request: HttpRequest): void {
  request.requestId ??= randomId("req");
  request.diagnostics ??= requestDiagnostics(request.headers);
}

export function diagnosticAuditFields(request: HttpRequest): Record<string, unknown> {
  initializeRequestDiagnostics(request);
  const d = request.diagnostics!;
  return {
    requestId: request.requestId,
    clientRequestId: d.clientRequestId ?? null,
    did: d.did ?? null,
    platform: d.platform ?? null,
    appVersion: d.appVersion ?? null,
    refreshAttemptAlias: d.refreshAttemptAlias ?? null,
  };
}

export function captureVerifiedIdentity(request: HttpRequest, userId: string, appId: string): void {
  initializeRequestDiagnostics(request);
  request.diagnostics!.verifiedUid = userId;
  request.diagnostics!.verifiedAppId = appId;
}

/** Mark a protocol-level failure at the producer, without inspecting wire bodies. */
export function markBusinessFailure(request: HttpRequest, code: unknown): void {
  initializeRequestDiagnostics(request);
  request.diagnostics!.businessError ??= typeof code === "string" &&
    /^(?:AINOVEL|AI|REQ|AUTH|SYS|READING|LLM)_[A-Z0-9_]{1,69}$/.test(code)
    ? code : "BUSINESS_REQUEST_FAILED";
}
