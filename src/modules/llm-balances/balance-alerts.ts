import { createHash } from "node:crypto";
import type { KVManager } from "../../infrastructure/kv/kv-manager.ts";
import type { FeishuClient } from "../feishu/feishu-client.ts";
import type { IntegrationReceipt, IntegrationReceipts } from "../feishu/integration-receipts.ts";
import type { BalanceConfig, BalanceRule, BalanceSnapshot } from "./balance-models.ts";
import type { StructuredLogger } from "../../infrastructure/logging/pino-logger.module.ts";

export interface BalanceAlertWindow { kind: string; label: string; }

type Level = "healthy" | "warning" | "critical";
interface AlertEvent { id: string; kind: "balance" | "query_failed" | "query_recovered"; level: Level; text: string; }
interface AlertState { level: Level; sentAt?: number; queryFailed: boolean; pending?: AlertEvent; delivery?: IntegrationReceipt["status"]; }

const vendorNames = new Map<string, string>([
  ["token-plan", "Alibaba Cloud Bailian"],
  ["minimax-plan", "MiniMax Coding Plan"],
  ["step-plan", "Step Coding Plan"],
  ["opencode-go", "OpenCode Go"],
  ["agent-plan", "Volcengine Ark"],
  ["openrouter", "OpenRouter"],
  ["bai", "B.AI"],
  ["aliyun", "Alibaba Cloud"],
  ["tencent", "Tencent Cloud"],
  ["volcengine", "Volcengine"],
  ["geyan", "Getui"],
]);

function alertHeader(sample: BalanceSnapshot, window?: BalanceAlertWindow): string {
  const vendor = vendorNames.get(sample.provider) ?? sample.provider;
  const keys = sample.sharedWith.join(", ");
  const provider = keys ? `${vendor} (${keys})` : vendor;
  const name = sample.label.trim().replace(/\s+/g, " ");
  const account = name && name !== sample.accountId ? `${name} (${sample.accountId})` : sample.accountId;
  return `[Zook Balance] Provider: ${provider} | Account: ${account}${window ? ` | ${window.label}` : ""}`;
}

function eventFor(sample: BalanceSnapshot, rule: BalanceRule, config: BalanceConfig, state: AlertState, now: Date, window?: BalanceAlertWindow): AlertEvent | undefined {
  const prefix = alertHeader(sample, window);
  const event = (kind: AlertEvent["kind"], level: Level, message: string): AlertEvent => ({
    id: createHash("sha256").update(`${sample.accountId}:${now.getTime()}:${kind}${window ? `:${window.kind}` : ""}`).digest("hex"), kind, level,
    text: `${prefix}\n${message}\nChecked at: ${sample.checkedAt ?? now.toISOString()}`,
  });
  if (sample.status !== "ok") {
    if (sample.failures >= config.failureCount && !state.queryFailed) {
      return event("query_failed", state.level, `Balance query failed ${sample.failures} consecutive times. Status: ${sample.status}. Last successful check: ${sample.lastSuccessAt ?? "never"}. Please check the provider credentials and permissions.`);
    }
    return;
  }
  if (state.queryFailed && sample.successfulSamples >= config.recoverySamples) return event("query_recovered", state.level, "Balance queries have recovered.");
  if (window && sample.metrics.some(item => item.unlimited)) {
    if (state.level !== "healthy" && sample.safeSamples >= config.recoverySamples) {
      return event("balance", "healthy", "Quota recovered: this window no longer has a limit.");
    }
    return;
  }
  const balance = sample.metrics.find(item => item.scope !== "key" && item.remaining !== null);
  if (!balance || balance.remaining === null) return;
  const remaining = window ? `${Number(balance.remaining.toFixed(2))}% remaining` : `${balance.remaining} ${balance.unit}`;
  const level: Level = balance.remaining < rule.critical ? "critical" : balance.remaining < rule.warning ? "warning" : "healthy";
  if (level === "healthy") {
    if (state.level !== "healthy" && sample.safeSamples >= config.recoverySamples) return event("balance", level, `Balance recovered: ${remaining}. Warning threshold: ${rule.warning} ${balance.unit}.`);
    return;
  }
  const interval = (level === "critical" ? config.criticalRepeatHours : config.warningRepeatHours) * 3600_000;
  if (state.level === level && now.getTime() - (state.sentAt ?? 0) < interval) return;
  return event("balance", level, `${level === "critical" ? "CRITICAL: Very low balance" : "WARNING: Low balance"}: ${remaining}.\nWarning threshold: ${rule.warning} ${balance.unit}; critical threshold: ${rule.critical} ${balance.unit}. Please review the account and top up if needed.`);
}

export class BalanceAlerts {
  constructor(private readonly kv: KVManager, private readonly sender: FeishuClient, private readonly receipts: IntegrationReceipts,
    private readonly logger?: StructuredLogger) {}

  async evaluate(sample: BalanceSnapshot, rule: BalanceRule, config: BalanceConfig, now: Date, window?: BalanceAlertWindow): Promise<void> {
    if (!rule.alerts) return;
    const key = window ? `${sample.accountId}:${window.kind}` : sample.accountId;
    const state = await this.kv.getJson<AlertState>("llm-balance-alert", key) ?? { level: "healthy", queryFailed: false };
    if (!state.pending) {
      const next = eventFor(sample, rule, config, state, now, window);
      if (!next) return;
      state.pending = next;
      // Persist the event before the external mutation; crash recovery reuses the exact same receipt.
      await this.kv.setJson("llm-balance-alert", key, state);
    }
    if (!await this.sender.ready()) return;
    const pending = state.pending;
    const receipt = await this.receipts.execute("balance-worker", "messages:send", pending.id, { text: pending.text }, id => this.sender.send(pending.text, id));
    this.logger?.info("LLM balance notification", { accountId: sample.accountId, notificationKind: pending.kind,
      outcome: receipt.status, operationId: receipt.operationId, resultId: receipt.result?.messageId });
    state.delivery = receipt.status;
    if (receipt.status === "accepted") {
      if (pending.kind === "balance") { state.level = pending.level; state.sentAt = now.getTime(); }
      else state.queryFailed = pending.kind === "query_failed";
      delete state.pending;
    } else if (receipt.status === "failed") {
      delete state.pending; // A definite rejection can be retried as a new event on a later scheduled check.
    }
    await this.kv.setJson("llm-balance-alert", key, state);
  }

  async status(accountId: string, windows: readonly BalanceAlertWindow[] = []) {
    const keys = [accountId, ...windows.map(window => `${accountId}:${window.kind}`)];
    const states = await Promise.all(keys.map(key => this.kv.getJson<AlertState>("llm-balance-alert", key)));
    const state = states.find(state => state?.level === "critical") ??
      states.find(state => state?.level === "warning") ?? states[0];
    return { level: state?.level ?? "healthy", delivery: state?.delivery, pending: states.some(state => Boolean(state?.pending)) };
  }
}
