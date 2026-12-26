import { randomUUID } from "node:crypto";
import type { PreparedLlmUpstreamHeaders } from "./llm-upstream-headers.ts";

/** OpenCode gateway headers are shared across plans. Embeddings have no conversation. */
export function buildOpenCodeUpstreamHeaders(
  prepared: PreparedLlmUpstreamHeaders | undefined,
  body: Record<string, unknown>,
): Record<string, string> {
  const headers: Record<string, string> = { "User-Agent": "Zook/1.0" };
  if (body.stream === true) headers.Accept = "text/event-stream";
  if (Array.isArray(body.messages)) {
    // Keep conversations stable and standalone calls (e.g. probes) independent.
    headers["x-opencode-session"] = (prepared && prepared.metadata.session_id) || randomUUID();
  }
  return headers;
}
