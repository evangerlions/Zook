import { MINIMAX_CODING_PLAN_BASE_URL, MINIMAX_CODING_PLAN_GLOBAL_BASE_URL } from "../../shared/llm-provider-type.ts";
import type { BalanceMetric, BalanceSample } from "../llm-balances/balance-models.ts";
import { queryPlanUsage, type PlanCredential } from "./plan-usage.ts";

export const miniMaxWindows = [
  { field: "interval", end: "end_time", kind: "minimax_5h_remaining", label: "5-hour quota" },
  { field: "weekly", end: "weekly_end_time", kind: "minimax_weekly_remaining", label: "Weekly quota" },
] as const;

function percent(value: unknown) {
  if (typeof value !== "string" || !/^\d+(?:\.\d+)?%$/.test(value)) return;
  const parsed = Number(value.slice(0, -1));
  if (parsed <= 100) return parsed;
}

// https://platform.minimax.cn/docs/m-plan/usage-rules
export function parseMiniMaxUsage(body: unknown): BalanceSample {
  const data = body as { base_resp?: { status_code?: unknown }; model_remains?: Record<string, unknown>[] } | null;
  const code = data?.base_resp?.status_code;
  if (code === 1016 || code === 1003) return { status: "unauthorized", metrics: [] };
  const invalid: BalanceSample = { status: "error", metrics: [], detail: "Incomplete or invalid MiniMax quota response." };
  if (code !== 0 || !Array.isArray(data?.model_remains)) return invalid;
  const pools = data.model_remains.filter(pool => pool?.model_name === "general");
  if (pools.length !== 1) return invalid;
  const [pool] = pools;
  const metrics: BalanceMetric[] = [];
  for (const { field, end, kind } of miniMaxWindows) {
    const status = pool[`current_${field}_status`];
    if (status === 3) {
      metrics.push({ kind, scope: "account", unit: "%", remaining: null, unlimited: true });
      continue;
    }
    if (status !== 1 && status !== 2) return invalid;
    const used = percent(pool[`current_${field}_used_percent`]);
    const total = percent(pool[`current_${field}_total_percent`]);
    const ms = pool[end];
    if (used === undefined || total !== 100 || typeof ms !== "number" || !Number.isSafeInteger(ms) || ms < 0 || ms > 8.64e15) return invalid;
    metrics.push({ kind, scope: "account", unit: "%", remaining: status === 2 ? 0 : 100 - used,
      resetAt: ms === 0 ? undefined : new Date(ms).toISOString() });
  }
  return { status: "ok", metrics };
}

const urls = new Map([MINIMAX_CODING_PLAN_BASE_URL, MINIMAX_CODING_PLAN_GLOBAL_BASE_URL]
  .map(base => [base, new URL("/backend/account/token_plan/remains_percent", base).href] as const));

export function queryMiniMaxUsage(credential: PlanCredential | undefined, fetcher: typeof fetch) {
  return queryPlanUsage({ name: "MiniMax", urls, parse: parseMiniMaxUsage }, credential, fetcher);
}
