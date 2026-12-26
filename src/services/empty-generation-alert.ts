import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { promisify } from "node:util";
import { FEISHU } from "../modules/feishu/feishu-config.ts";
import type { FeishuClient } from "../modules/feishu/feishu-client.ts";
import type { StructuredLogger } from "../infrastructure/logging/pino-logger.module.ts";

export interface EmptyGenerationEvent {
  requestId?: string;
  model: string;
  provider: string;
  sceneKey: string;
  reasoningTokens: number;
  recovered: boolean;
}

const windowMs = 300_000;
type Send = (text: string, id: string) => Promise<unknown>;

export function generationSender(client: Pick<FeishuClient, "send">, profile?: string,
  run = promisify(execFile)): Send {
  return async (text, id) => {
    // Open IDs are app-scoped. Never use an arbitrary machine's default bot.
    if (profile) {
      try {
        return await run("lark-cli", ["im", "+messages-send", "--as", "bot", "--profile", profile,
          "--user-id", FEISHU.recipient, "--text", text, "--idempotency-key", id], { timeout: 8000 });
      } catch (error) {
        // Only fall back if the CLI never started. A timeout could mean delivery succeeded.
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
    }
    return client.send(text, id);
  };
}

export function generationAlerts(send: Send, logger: Pick<StructuredLogger, "warn" | "error">, now = Date.now) {
  const windows = new Map<string, { times: number[]; mutedUntil: number }>();
  return (event: EmptyGenerationEvent): void => {
    const time = now();
    const group = windows.get(event.model) ?? { times: [], mutedUntil: 0 };
    group.times = group.times.filter(t => t > time - windowMs).slice(-4);
    group.times.push(time);
    windows.set(event.model, group);
    logger.warn("llm_empty_generation", { ...event });
    const burst = group.times.length >= 5 && time >= group.mutedUntil;
    if (event.recovered && !burst) return;
    if (burst) group.mutedUntil = time + windowMs;
    const text = [
      "[Zook warning] Empty generation" + (burst ? " (5+ in 5 min)" : ""),
      "Retry: " + (event.recovered ? "recovered" : "failed"),
      "Provider: " + event.provider, "Model: " + event.model, "Scene: " + event.sceneKey,
      "Reasoning tokens: " + event.reasoningTokens, "Request: " + (event.requestId ?? "unknown"),
    ].join("\n");
    void send(text, randomUUID()).catch(() => {
      logger.error("llm_empty_generation_alert_failed", { requestId: event.requestId, model: event.model });
    });
  };
}

let notify: ((event: EmptyGenerationEvent) => void) | undefined;
export function configureGenerationAlerts(client: FeishuClient, logger: StructuredLogger): void {
  notify = generationAlerts(generationSender(client, process.env.ZOOK_FEISHU_CLI_PROFILE?.trim()), logger);
}
export function notifyEmptyGeneration(event: EmptyGenerationEvent): void {
  notify?.(event);
}
