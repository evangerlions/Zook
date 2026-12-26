import type { BalanceMetric, BalanceSample } from "../llm-balances/balance-models.ts";

export const openCodeGoWindows = [
  { field: "rolling", kind: "opencode_go_5h_remaining", label: "5-hour quota" },
  { field: "weekly", kind: "opencode_go_weekly_remaining", label: "Weekly quota" },
  { field: "monthly", kind: "opencode_go_monthly_remaining", label: "Monthly quota" },
] as const;

type Meter = { status?: unknown; percent?: unknown; resetsAt?: unknown };

// https://opencode.ai/docs/console/go#usage reports percent used, not remaining.
export function parseOpenCodeGoUsage(body: unknown): BalanceSample {
  const usage = (body as { usage?: Record<string, Meter> } | null)?.usage;
  const metrics: BalanceMetric[] = [];
  for (const { field, kind } of openCodeGoWindows) {
    const { status, percent, resetsAt } = usage?.[field] ?? {};
    if ((status !== "ok" && status !== "rate-limited") ||
        typeof percent !== "number" || !Number.isInteger(percent) || percent < 0 || percent > 100 ||
        typeof resetsAt !== "string" || !Number.isFinite(Date.parse(resetsAt))) {
      return { status: "error", metrics: [], detail: "Incomplete or invalid OpenCode Go quota response." };
    }
    metrics.push({ kind, scope: "account", unit: "%", remaining: status === "rate-limited" ? 0 : 100 - percent,
      resetAt: new Date(resetsAt).toISOString() });
  }
  return { status: "ok", metrics };
}

export async function queryOpenCodeGoUsage(key: string | undefined, fetcher: typeof fetch): Promise<BalanceSample> {
  if (!key?.trim()) return { status: "unconfigured", metrics: [] };
  try {
    const response = await fetcher("https://opencode.ai/inference/go/v1/usage", {
      method: "GET", headers: { Authorization: `Bearer ${key}` }, redirect: "error", signal: AbortSignal.timeout(10000),
    });
    if (response.status === 401 || response.status === 403) return { status: "unauthorized", metrics: [] };
    if (!response.ok) return { status: "error", metrics: [], detail: `OpenCode Go usage returned HTTP ${response.status}.` };
    return parseOpenCodeGoUsage(await response.json());
  } catch {
    return { status: "error", metrics: [], detail: "OpenCode Go usage query failed." };
  }
}
