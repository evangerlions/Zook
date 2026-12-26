import type { AdminSessionRecord } from "./records.ts";

export interface AccessTokenPayload {
  credential_ver?: number;
  sub: string;
  app_id: string;
  type: "access";
  jti: string;
  ver: number;
  iat: number;
  exp: number;
}

export interface AuthContext {
  credentialVersion?: number;
  userId: string;
  appId: string;
  tokenId: string;
  tokenVersion: number;
  expiresAt: string;
}

export interface RequestDiagnostics {
  transportOwned: boolean;
  clientRequestId?: string;
  did?: string;
  clientUidHint?: string;
  clientAppId?: string;
  platform?: string;
  appVersion?: string;
  locale?: string;
  region?: string;
  countryCode?: string;
  refreshAttemptAlias?: string;
  credentialRecordAlias?: string;
  issuedCredentialRecordAlias?: string;
  verifiedUid?: string;
  verifiedAppId?: string;
  reason?: string;
  businessError?: string;
  outcome?: "finished" | "aborted" | "stream_error";
}

export interface HttpRequest {
  method: string;
  path: string;
  headers: Record<string, string | undefined>;
  query?: Record<string, string | undefined>;
  body?: unknown;
  hostname?: string;
  ipAddress?: string;
  trustedProxy?: boolean;
  requestId?: string;
  diagnostics?: RequestDiagnostics;
  cookies?: Record<string, string>;
  auth?: AuthContext;
  adminSession?: AdminSessionRecord | null;
  signal?: AbortSignal;
}

export interface HttpResponse<T> {
  statusCode: number;
  headers?: Record<string, string>;
  body: ResultEnvelope<T>;
  contentType?: string;
  streamBody?: AsyncIterable<string>;
  rawBody?: string;
}

export interface ResultEnvelope<T> {
  code: string;
  message: string;
  data: T;
  requestId: string;
}
