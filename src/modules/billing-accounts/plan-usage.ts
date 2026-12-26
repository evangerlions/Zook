import type { BalanceSample } from "../llm-balances/balance-models.ts";

export interface PlanCredential { apiKey: string; baseUrl: string; }

interface UsageApi {
  name: string;
  urls: ReadonlyMap<string, string>;
  parse(body: unknown): BalanceSample;
}

// The configured chat region selects one fixed usage endpoint. Never retry a secret in another region.
export async function queryPlanUsage(api: UsageApi, credential: PlanCredential | undefined, fetcher: typeof fetch): Promise<BalanceSample> {
  if (!credential?.apiKey.trim()) return { status: "unconfigured", metrics: [] };
  const url = api.urls.get(credential.baseUrl.replace(/\/+$/, ""));
  if (!url) return { status: "error", metrics: [], detail: `Use an official ${api.name} provider URL.` };
  try {
    const response = await fetcher(url, {
      method: "GET", headers: { Authorization: `Bearer ${credential.apiKey}` }, redirect: "error", signal: AbortSignal.timeout(10000),
    });
    if (response.status === 401 || response.status === 403) return { status: "unauthorized", metrics: [] };
    if (!response.ok) return { status: "error", metrics: [], detail: `${api.name} usage returned HTTP ${response.status}.` };
    return api.parse(await response.json());
  } catch {
    return { status: "error", metrics: [], detail: `${api.name} usage query failed.` };
  }
}
