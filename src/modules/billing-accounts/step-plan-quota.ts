import { STEP_CODING_PLAN_BASE_URL, STEP_CODING_PLAN_GLOBAL_BASE_URL } from "../../shared/llm-provider-type.ts";
import type { BalanceSample } from "../llm-balances/balance-models.ts";

export interface StepPlanCredential { apiKey: string; baseUrl: string; }

function credits(value: unknown) {
  if (typeof value !== "string" || !/^\d+$/.test(value)) return;
  const amount = Number(value);
  if (Number.isSafeInteger(amount)) return amount;
}

function timestamp(ms: unknown) {
  if (typeof ms === "number" && Number.isSafeInteger(ms) && ms > 0 && ms <= 8.64e15) return new Date(ms).toISOString();
}

// Only the subscription bucket belongs to the plan. Other credits may expire independently.
export function parseStepPlanUsage(body: unknown): BalanceSample {
  const data = body as { schema_version?: unknown; plan?: { state?: unknown };
    quota?: { state?: unknown; allowed?: unknown; credit_buckets?: Record<string, unknown>[] } } | null;
  const quota = data?.quota;
  const invalid: BalanceSample = { status: "error", metrics: [], detail: "Incomplete or invalid Step Plan usage." };
  if (data?.schema_version !== 1 || data.plan?.state !== "known" || quota?.state !== "known" ||
      typeof quota.allowed !== "boolean" || !Array.isArray(quota.credit_buckets)) return invalid;
  const subscriptions = quota.credit_buckets.filter(bucket => bucket?.type === "subscription");
  if (subscriptions.length !== 1) return invalid;
  const [bucket] = subscriptions;
  const total = credits(bucket.total);
  const remaining = credits(bucket.remaining);
  const expiresAt = timestamp(bucket.expires_at_ms);
  const resetAt = timestamp(bucket.resets_at_ms);
  if (!total || remaining === undefined || remaining > total || !expiresAt ||
      (bucket.resets_at_ms != null && !resetAt)) return invalid;
  return { status: "ok", metrics: [{
    kind: "step_plan_remaining", scope: "account", unit: "%", remaining: remaining * 100 / total,
    creditRemaining: remaining, creditTotal: total, expiresAt, resetAt, allowed: quota.allowed,
  }] };
}

export async function queryStepPlanUsage(credential: StepPlanCredential | undefined, fetcher: typeof fetch): Promise<BalanceSample> {
  if (!credential?.apiKey.trim()) return { status: "unconfigured", metrics: [] };
  const base = credential.baseUrl.replace(/\/+$/, "");
  if (base !== STEP_CODING_PLAN_BASE_URL && base !== STEP_CODING_PLAN_GLOBAL_BASE_URL) {
    return { status: "error", metrics: [], detail: "Use an official Step Plan provider URL." };
  }
  try {
    const response = await fetcher(`${base}/usage`, {
      method: "GET", headers: { Authorization: `Bearer ${credential.apiKey}` }, redirect: "error", signal: AbortSignal.timeout(10000),
    });
    if (response.status === 401 || response.status === 403) return { status: "unauthorized", metrics: [] };
    if (!response.ok) return { status: "error", metrics: [], detail: `Step Plan usage returned HTTP ${response.status}.` };
    return parseStepPlanUsage(await response.json());
  } catch {
    return { status: "error", metrics: [], detail: "Step Plan usage query failed." };
  }
}
