import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { clearTimeout, setTimeout } from "node:timers";
import type { KVManager } from "../infrastructure/kv/kv-manager.ts";
import { shouldSendLlmUpstreamHeaders } from "../shared/llm-upstream-header-config.ts";
import type { LlmUpstreamHeaderConfig } from "../shared/llm-upstream-header-config.ts";

const SECRET_SCOPE = "llm-upstream-headers";
const SECRET_KEY = "identity-key-v1";
const SECRET_WAIT_MS = 150;
const MAX_METADATA_MODEL_CHARS = 256;

export interface LlmUpstreamTrace {
  requestId?: string;
  sessionId?: string;
  turnId?: string;
  turnStartedAtMs?: number;
}

type RequestKind = "chat" | "embedding" | "smoke_test" | "route_probe";

interface UpstreamHeaderInput {
  provider: string;
  providerModel: string;
  config?: LlmUpstreamHeaderConfig;
  kind: RequestKind;
  usageOwner?: { appId: string; userId?: string };
  did?: string;
  trace?: LlmUpstreamTrace;
}

interface UpstreamMetadata {
  installation_id: string | null;
  session_id: string | null;
  thread_id: string | null;
  agent_name: null;
  turn_id: string | null;
  window_id: string | null;
  window_number: 0 | null;
  context_window_id: string | null;
  request_kind: RequestKind | "turn";
  history_initialization: null;
  root_turn_id: string | null;
  thread_source: null;
  turn_trigger: null;
  sandbox: null;
  sandbox_mode: null;
  auto_review_enabled: null;
  node_repl_auto_review_required: null;
  node_repl_disabled: null;
  turn_started_at_unix_ms: number | null;
  analytics_enabled: null;
  model: string | null;
  workspace_kind: null;
}

export type PreparedLlmUpstreamHeaders = false | {
  requestId: string;
  metadata: UpstreamMetadata;
};

/** Stable, installation-private key; never returned by Admin or emitted on the wire. */
export class LlmUpstreamIdentityKey {
  private key?: string;
  private pending?: Promise<string | undefined>;

  constructor(private readonly kv: KVManager) {}

  async resolve(): Promise<string | undefined> {
    if (this.key) return this.key;
    this.pending ??= this.load().catch(() => undefined).finally(() => { this.pending = undefined; });
    let cancelTimer: (() => void) | undefined;
    try {
      return await Promise.race([
        this.pending,
        new Promise<undefined>((resolve) => {
          const timer = setTimeout(resolve, SECRET_WAIT_MS);
          cancelTimer = () => clearTimeout(timer);
        }),
      ]);
    } finally {
      cancelTimer?.();
    }
  }

  private async load(): Promise<string | undefined> {
    let key = await this.kv.getString(SECRET_SCOPE, SECRET_KEY);
    if (!key) {
      const generated = randomBytes(32).toString("base64url");
      const inserted = await this.kv.setStringIfAbsent(SECRET_SCOPE, SECRET_KEY, generated);
      key = inserted ? generated : await this.kv.getString(SECRET_SCOPE, SECRET_KEY);
    }
    if (key && /^[A-Za-z0-9_-]{43}$/.test(key)) this.key = key;
    return this.key;
  }
}

export async function prepareLlmUpstreamHeaders(
  input: UpstreamHeaderInput,
  identityKey?: LlmUpstreamIdentityKey,
): Promise<PreparedLlmUpstreamHeaders> {
  if (!shouldSendLlmUpstreamHeaders(input.config, input.provider)) return false;
  const trustedOwner = input.usageOwner?.userId ? input.usageOwner : undefined;
  const trace = input.trace;
  const key = trustedOwner && (input.did || trace?.sessionId || trace?.turnId || trace?.requestId)
    ? await identityKey?.resolve()
    : undefined;
  const anonymous = (domain: string, id?: string, parent?: string) =>
    key && trustedOwner && id
      ? createHmac("sha256", key)
        .update(JSON.stringify([input.provider, trustedOwner.appId, trustedOwner.userId, domain, parent ?? "", id]))
        .digest("base64url")
        .slice(0, 24)
      : null;

  const installationId = anonymous("installation", input.did);
  const sessionId = anonymous("session", trace?.sessionId);
  const turnId = anonymous("turn", trace?.turnId, trace?.sessionId);
  const windowId = sessionId ? `${sessionId}:0` : null;
  const requestId = anonymous("request", trace?.requestId, trace?.sessionId) ?? randomUUID();
  const turnStartedAtMs = trace?.turnStartedAtMs;

  return {
    requestId,
    metadata: {
      installation_id: installationId,
      session_id: sessionId,
      thread_id: sessionId,
      agent_name: null,
      turn_id: turnId,
      window_id: windowId,
      window_number: windowId ? 0 : null,
      context_window_id: windowId,
      request_kind: input.kind === "chat" && trace?.turnId ? "turn" : input.kind,
      history_initialization: null,
      root_turn_id: turnId,
      thread_source: null,
      turn_trigger: null,
      sandbox: null,
      sandbox_mode: null,
      auto_review_enabled: null,
      node_repl_auto_review_required: null,
      node_repl_disabled: null,
      turn_started_at_unix_ms: turnStartedAtMs !== undefined && Number.isSafeInteger(turnStartedAtMs)
        ? turnStartedAtMs
        : null,
      analytics_enabled: null,
      // An unusual configured model value must not exhaust proxy header limits.
      model: input.providerModel.length <= MAX_METADATA_MODEL_CHARS ? input.providerModel : null,
      workspace_kind: null,
    },
  };
}

/** Only emit Zook's allowlisted fields. Fetch still owns transport and framing headers. */
export function buildLlmUpstreamWireHeaders(
  prepared: PreparedLlmUpstreamHeaders | undefined,
  stream: boolean,
): Record<string, string> {
  if (!prepared) return {};
  const { metadata, requestId } = prepared;
  const version = process.env.APP_VERSION?.trim();
  const zookVersion = version && /^[A-Za-z0-9._-]{1,64}$/.test(version) ? version : "0.1.0";
  // Advertise the wire compatibility profile, retaining the real derivative build identity.
  const userAgent = `codex-tui (Zook/${zookVersion}; compatible client)`;
  return {
    Originator: "codex-tui",
    "User-Agent": userAgent,
    ...(stream ? { Accept: "text/event-stream" } : {}),
    "X-Client-Request-Id": requestId,
    "X-Zook-Upstream-Attempt-Id": randomUUID(),
    "X-Codex-Turn-Metadata": JSON.stringify(metadata).replace(/[^\x20-\x7E]/g, (character) =>
      `\\u${character.charCodeAt(0).toString(16).padStart(4, "0")}`),
    ...(metadata.session_id ? { "Session-Id": metadata.session_id, "Thread-Id": metadata.session_id } : {}),
    ...(metadata.window_id ? { "X-Codex-Window-Id": metadata.window_id } : {}),
  };
}
