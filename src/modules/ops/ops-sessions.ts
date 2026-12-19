import { randomBytes, randomUUID, timingSafeEqual, createHash } from "node:crypto";
import type { KVManager } from "../../infrastructure/kv/kv-manager.ts";
import { unauthorized } from "../../shared/errors.ts";
import type { AdminSessionRecord } from "../../shared/types.ts";

export type OpsRole = "operator" | "monitor" | "feedback";

interface Session {
  id: string;
  username: string;
  role: OpsRole;
  createdAt: number;
  accessExpiresAt: number;
  refreshExpiresAt: number;
  accessDigest: string;
  refreshDigest: string;
}

const scope = "zook.ops.sessions";
const accessMs = 10 * 60_000;
const dayMs = 24 * 60 * 60_000;
const monitorWindowMs = 30 * dayMs;
const fixedWindowMs = 7 * dayMs;
const digest = (value: string) => createHash("sha256").update(value).digest("hex");
const matches = (value: string, expected: string) =>
  timingSafeEqual(Buffer.from(digest(value), "hex"), Buffer.from(expected, "hex"));
const token = (prefix: string, id: string) => `${prefix}${id}.${randomBytes(32).toString("base64url")}`;
const idFromToken = (value: string, prefix: string) => {
  const match = /^([\da-f-]{36})\.[\w-]{43}$/.exec(value.slice(prefix.length));
  if (!value.startsWith(prefix) || !match) unauthorized("ADMIN_AUTH_REQUIRED", "Invalid operations session.");
  return match[1]!;
};

export class OpsSessions {
  constructor(private readonly kv: KVManager, private readonly now = Date.now) {}

  async issue(username: string, role: OpsRole) {
    const now = this.now();
    const base = { id: randomUUID(), username, role, createdAt: now,
      refreshExpiresAt: now + (role === "monitor" ? monitorWindowMs : fixedWindowMs) };
    const { session, credentials } = this.rotate(base, now);
    await this.kv.setJson(scope, session.id, session, this.ttl(session));
    return credentials;
  }

  async access(value: string): Promise<AdminSessionRecord & { opsRole: OpsRole }> {
    const id = idFromToken(value, "zoa_");
    const session = await this.kv.getJson<Session>(scope, id);
    if (!session || session.accessExpiresAt <= this.now() || !matches(value, session.accessDigest)) {
      unauthorized("ADMIN_AUTH_REQUIRED", "Invalid or expired operations access token.");
    }
    return { id, username: session.username, opsRole: session.role,
      createdAt: new Date(session.createdAt).toISOString(), expiresAt: new Date(session.accessExpiresAt).toISOString() };
  }

  async refresh(value: string) {
    const id = idFromToken(value, "zor_");
    const raw = await this.kv.getString(scope, id);
    const previous = raw ? JSON.parse(raw) as Session : undefined;
    const now = this.now();
    if (!previous || previous.refreshExpiresAt <= now || !matches(value, previous.refreshDigest)) {
      unauthorized("ADMIN_AUTH_REQUIRED", "Invalid or expired operations refresh token.");
    }
    const refreshExpiresAt = previous.role === "monitor" ? now + monitorWindowMs : previous.refreshExpiresAt;
    const { session, credentials } = this.rotate({ ...previous, refreshExpiresAt }, now);
    if (!await this.kv.applyAtomic(scope, {
      compare: [{ key: id, value: raw! }],
      set: [{ key: id, value: JSON.stringify(session), ttlSeconds: this.ttl(session) }],
    })) unauthorized("ADMIN_AUTH_REQUIRED", "Operations session was already refreshed or revoked.");
    return credentials;
  }

  async revoke(id: string, username: string) {
    const existing = await this.kv.getJson<Session>(scope, id);
    if (existing?.username === username) await this.kv.delete(scope, id);
  }

  private ttl(session: Session) {
    return Math.max(1, Math.ceil((session.refreshExpiresAt - this.now()) / 1000));
  }

  private rotate(base: Omit<Session, "accessExpiresAt" | "accessDigest" | "refreshDigest">, now: number) {
    const accessToken = token("zoa_", base.id), refreshToken = token("zor_", base.id);
    const accessExpiresAt = Math.min(now + accessMs, base.refreshExpiresAt);
    const session = { ...base, accessExpiresAt, accessDigest: digest(accessToken), refreshDigest: digest(refreshToken) };
    return { session, credentials: { sessionId: base.id, role: base.role, accessToken, refreshToken,
      accessExpiresAt: new Date(accessExpiresAt).toISOString(), refreshExpiresAt: new Date(base.refreshExpiresAt).toISOString() } };
  }
}
