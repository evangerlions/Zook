import { sha256 } from "../../shared/utils.ts";
import type { AuthSession } from "../../shared/types.ts";

const recordAliasKey: unique symbol = Symbol("issuedRefreshRecordAlias");
type ObservedSession = AuthSession & { [recordAliasKey]?: string };

/** Non-secret alias of an internal record ID, never a hash of a credential. */
export function refreshRecordAlias(recordId: string): string {
  return sha256("refresh-record:" + recordId).slice(0, 24);
}

/** Internal-only non-enumerable metadata (not part of the public token contract). */
export function withIssuedRefreshRecord(session: AuthSession, recordId: string): AuthSession {
  Object.defineProperty(session, recordAliasKey, { value: refreshRecordAlias(recordId) });
  return session;
}

export function issuedRefreshRecordAlias(session: object): string | undefined {
  return (session as Partial<ObservedSession>)[recordAliasKey];
}
