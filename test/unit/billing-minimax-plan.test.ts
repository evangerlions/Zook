import assert from "node:assert/strict";
import test from "node:test";
import { InMemoryKVBackend, KVManager } from "../../src/infrastructure/kv/kv-manager.ts";
import { AccountStore } from "../../src/modules/billing-accounts/account-store.ts";
import { AccountMonitor } from "../../src/modules/billing-accounts/account-monitor.ts";
import { llmQueryCredential } from "../../src/modules/billing-accounts/llm-query-credential.ts";
import { billingProviderOptions } from "../../src/modules/billing-accounts/provider-links.ts";
import { parseMiniMaxUsage, queryMiniMaxUsage } from "../../src/modules/billing-accounts/minimax-plan-quota.ts";
import { BalanceAlerts } from "../../src/modules/llm-balances/balance-alerts.ts";
import { defaultBalanceConfig } from "../../src/modules/llm-balances/balance-models.ts";
import { IntegrationReceipts } from "../../src/modules/feishu/integration-receipts.ts";
import { SecretReferenceResolver } from "../../src/services/secret-reference-resolver.ts";

function usage(overrides = {}) {
  return { base_resp: { status_code: 0 }, model_remains: [{
    model_name: "general", current_interval_status: 1, current_interval_used_percent: "8%", current_interval_total_percent: "100%",
    end_time: 1798314562568, current_weekly_status: 1, current_weekly_used_percent: "19.5%", current_weekly_total_percent: "100%",
    weekly_end_time: 1798901346313, ...overrides,
  }] };
}

test("MiniMax distinguishes remaining, exhausted, unlimited and malformed quota windows", () => {
  assert.deepEqual(parseMiniMaxUsage(usage()).metrics.map(m => [m.remaining, m.resetAt]), [
    [92, "2026-12-26T19:49:22.568Z"], [80.5, "2027-01-02T14:49:06.313Z"],
  ]);
  const limited = parseMiniMaxUsage(usage({ current_interval_status: 3, current_weekly_status: 2 }));
  assert.equal(limited.metrics[0].unlimited, true);
  assert.equal(limited.metrics[0].remaining, null);
  assert.equal(limited.metrics[1].remaining, 0);
  for (const body of [undefined, {}, { ...usage(), base_resp: { status_code: 500 } },
    { ...usage(), model_remains: usage().model_remains.concat(usage().model_remains) },
    ...[{ current_interval_status: 4 }, { current_interval_used_percent: "101%" }, { current_weekly_used_percent: "" },
      { weekly_end_time: "invalid" }, { current_weekly_total_percent: "0%" }, { model_name: "unknown" }].map(usage)]) {
    assert.equal(parseMiniMaxUsage(body).status, "error");
  }
  for (const status_code of [1016, 1003]) assert.equal(parseMiniMaxUsage({ base_resp: { status_code } }).status, "unauthorized");
});

test("MiniMax uses one approved host and rejects arbitrary URLs and authentication redirects", async () => {
  const apiKey = "test-token";
  const calls: string[] = [];
  const fetcher: typeof fetch = async (url, init) => {
    calls.push(String(url));
    assert.equal(init?.redirect, "error");
    assert.equal(new Headers(init?.headers).get("authorization"), "Bearer " + apiKey);
    return new Response(apiKey, { status: 403 });
  };
  for (const host of ["api.minimax.cn", "api.minimax.io"]) {
    const sample = await queryMiniMaxUsage({ apiKey, baseUrl: "https://" + host + "/v1/" }, fetcher);
    assert.equal(sample.status, "unauthorized");
    assert.ok(!JSON.stringify(sample).includes(apiKey));
    assert.equal(calls.at(-1), "https://" + host + "/backend/account/token_plan/remains_percent");
  }
  assert.equal((await queryMiniMaxUsage({ apiKey, baseUrl: "https://api.minimax.cn.example.com/v1" }, fetcher)).status, "error");
  assert.equal(calls.length, 2);
});

test("linked MiniMax account refreshes on schedule and recovers each alert independently", async () => {
  const kv = await KVManager.create({ backend: new InMemoryKVBackend() });
  const store = new AccountStore(kv, ["test"]);
  const provider = { key: "mini", type: "minimax_coding_plan", baseUrl: "https://api.minimax.cn/v1", apiKey: "{{zook.ps.mini}}" };
  assert.deepEqual(billingProviderOptions([provider]), [{ key: "mini", label: "mini", accountType: "minimax-plan" }]);
  const draft = { name: "MiniMax CN", type: "minimax-plan", providers: ["mini"], alerts: true, warning: 20, critical: 5 };
  for (const patch of [{ providers: [] }, { warning: 101 }, { credential: "copy" }]) await assert.rejects(store.save({ ...draft, ...patch }));
  const account = await store.save(draft);
  assert.equal(account.credentialSource, "llm");
  assert.equal(await store.credential(account.id), undefined);
  const resolver = new SecretReferenceResolver({ getValue: async () => "test-key" } as any);
  const credential = llmQueryCredential(store, { getCurrentConfig: async () => ({ providers: [provider] }) } as any, resolver);
  const messages: string[] = [];
  const alerts = new BalanceAlerts(kv, { ready: async () => true,
    send: async (text: string) => ({ messageId: String(messages.push(text)) }) } as any, new IntegrationReceipts(kv));
  let calls = 0;
  const monitor = new AccountMonitor(store, kv, { get: async () => defaultBalanceConfig() } as any, alerts, async () => {
    calls++;
    if (calls === 1) return Response.json(usage({ current_interval_status: 2, current_weekly_used_percent: "90%" }));
    if (calls === 2) return Response.json({ base_resp: { status_code: 1016 } });
    return Response.json(usage({ current_interval_status: 3 }));
  }, undefined, credential);
  const check = async (minutes: number) => {
    await kv.delete("billing-lock", account.id);
    await monitor.runDueChecks(new Date(Date.now() + minutes * 60000));
    return (await monitor.document()).accounts[0];
  };
  const first = await check(0);
  assert.equal(first.alert.level, "critical");
  assert.match(messages[0], /MiniMax Coding Plan.*5-hour quota/);
  assert.match(messages[1], /Weekly quota/);
  await check(1);
  assert.equal(calls, 1);
  const failed = await check(6);
  assert.equal(failed.sample?.status, "unauthorized");
  assert.equal(failed.sample?.stale, true);
  assert.deepEqual(failed.sample?.metrics, first.sample?.metrics);
  assert.equal((await check(12)).alert.level, "critical");
  assert.equal((await check(18)).alert.level, "healthy");
  assert.equal(messages.length, 4);
});
