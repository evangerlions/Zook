import assert from "node:assert/strict";
import test from "node:test";
import { InMemoryKVBackend, KVManager } from "../../src/infrastructure/kv/kv-manager.ts";
import { AccountStore } from "../../src/modules/billing-accounts/account-store.ts";
import { AccountMonitor } from "../../src/modules/billing-accounts/account-monitor.ts";
import { llmQueryCredential } from "../../src/modules/billing-accounts/llm-query-credential.ts";
import { parseStepPlanUsage, queryStepPlanUsage } from "../../src/modules/billing-accounts/step-plan-quota.ts";
import { BalanceAlerts } from "../../src/modules/llm-balances/balance-alerts.ts";
import { defaultBalanceConfig } from "../../src/modules/llm-balances/balance-models.ts";
import { IntegrationReceipts } from "../../src/modules/feishu/integration-receipts.ts";
import { SecretReferenceResolver } from "../../src/services/secret-reference-resolver.ts";

const baseUrl = "https://api.stepfun.ai/step_plan/v1";
const bucket = { type: "subscription", total: "8000000000", remaining: "7999999068", expires_at_ms: 1800886975000, resets_at_ms: null };
function usage(overrides = {}) {
  return { schema_version: 1, plan: { state: "known" },
    quota: { state: "known", allowed: true, credit_buckets: [{ ...bucket, ...overrides }, { type: "bonus" }] } };
}
const draft = { name: "Global", type: "step-plan", providers: ["step-global"], alerts: true, warning: 20, critical: 5 };

test("Step Plan preserves exact subscription credits, expiry and optional reset without mixing bonus buckets", () => {
  const [metric] = parseStepPlanUsage(usage()).metrics;
  assert.equal(metric.remaining, 99.99998835);
  assert.equal(metric.creditTotal, 8000000000);
  assert.equal(metric.creditRemaining, 7999999068);
  assert.equal(metric.expiresAt, "2027-01-25T14:22:55.000Z");
  assert.equal(metric.resetAt, undefined);
  const empty = usage({ remaining: "0", resets_at_ms: 1800886975000 });
  empty.quota.allowed = false;
  const [exhausted] = parseStepPlanUsage(empty).metrics;
  assert.equal(exhausted.remaining, 0);
  assert.equal(exhausted.allowed, false);
  assert.equal(exhausted.resetAt, metric.expiresAt);
});

test("Step Plan rejects ambiguous or corrupt usage instead of reporting a false zero", () => {
  for (const invalid of [null, {}, { ...usage(), schema_version: 2 }, { ...usage(), plan: { state: "unknown" } },
    ...[{ state: "unknown" }, { allowed: "yes" }, { credit_buckets: [] }, { credit_buckets: [bucket, bucket] }]
      .map(patch => ({ ...usage(), quota: { ...usage().quota, ...patch } })),
    ...[{ expires_at_ms: "NaN" }, { resets_at_ms: -2 }, { total: "0" }, { type: "other" },
      { remaining: "-1" }, { remaining: null }, { remaining: "8000000001" }, { total: "9007199254740992" }].map(usage)]) {
    assert.deepEqual(parseStepPlanUsage(invalid).metrics, []);
    assert.equal(parseStepPlanUsage(invalid).status, "error");
  }
});

test("Step Plan only uses matching official subscription hosts, never follows redirects or exposes errors", async () => {
  const apiKey = "synthetic-step-secret";
  let calls = 0;
  const fetcher = async () => { calls++; return new Response(apiKey, { status: 401 }); };
  assert.equal((await queryStepPlanUsage(undefined, fetcher)).status, "unconfigured");
  for (const url of ["https://api.stepfun.ai/v1", "https://api.stepfun.ai.example.com/step_plan/v1", "http://api.stepfun.ai/step_plan/v1"]) {
    assert.equal((await queryStepPlanUsage({ apiKey, baseUrl: url }, fetcher)).status, "error");
  }
  assert.equal(calls, 0);
  const failure = await queryStepPlanUsage({ apiKey, baseUrl }, fetcher);
  assert.equal(failure.status, "unauthorized");
  assert.equal(calls, 1);
  assert.ok(!JSON.stringify(failure).includes(apiKey));
  const cn = "https://api.stepfun.com/step_plan/v1";
  const result = await queryStepPlanUsage({ apiKey, baseUrl: cn + "/" }, async (url, options) => {
    assert.equal(url, cn + "/usage");
    assert.equal(options?.redirect, "error");
    return Response.json(usage());
  });
  assert.equal(result.status, "ok");
  const error = await queryStepPlanUsage({ apiKey, baseUrl }, async () => { throw new Error(apiKey); });
  assert.equal(error.status, "error");
  assert.ok(!JSON.stringify(error).includes(apiKey));
});

test("Step scheduled and manual checks share live secrets, stale samples and threshold alerts", async () => {
  const kv = await KVManager.create({ backend: new InMemoryKVBackend() });
  const store = new AccountStore(kv, ["test"]);
  for (const invalid of [{ providers: [] }, { credential: "copy" }, { warning: 101 }, { login: {} }]) {
    await assert.rejects(store.save({ ...draft, ...invalid }));
  }
  const account = await store.save(draft);
  assert.equal(account.mode, "automatic");
  assert.equal(await store.credential(account.id), undefined);
  const provider = { key: "step-global", type: "step_coding_plan", baseUrl, apiKey: "{{zook.ps.step}}" };
  let key = "private-test-key";
  const resolver = new SecretReferenceResolver({ getValue: async () => key } as any);
  const credential = llmQueryCredential(store, { getCurrentConfig: async () => ({ providers: [provider] }) } as any, resolver);
  const messages: string[] = [];
  const alerts = new BalanceAlerts(kv, { ready: async () => true,
    send: async (text: string) => ({ messageId: String(messages.push(text)) }) } as any, new IntegrationReceipts(kv));
  let calls = 0;
  const monitor = new AccountMonitor(store, kv, { get: async () => defaultBalanceConfig() } as any, alerts, async (url, options) => {
    assert.equal(url, baseUrl + "/usage");
    assert.equal(new Headers(options?.headers).get("Authorization"), "Bearer " + key);
    calls++;
    if (calls === 2) return new Response(null, { status: 403 });
    return Response.json(calls === 1 ? usage({ remaining: "80000000" }) : usage());
  }, undefined, credential);
  const at = (min: number) => new Date(Date.UTC(2026, 11, 28, 0, min));
  await monitor.runDueChecks(at(0));
  await monitor.runDueChecks(at(1));
  const doc = await monitor.document();
  assert.equal(calls, 1);
  assert.equal(doc.accounts[0].alert.level, "critical");
  assert.equal(doc.accounts[0].credentialConfigured, true);
  assert.ok(!JSON.stringify(doc).includes(key));
  assert.match(messages[0], /Step Coding Plan.*\nCRITICAL.*1 %/);
  key = "rotated-key";
  const refresh = async (min: number) => {
    await kv.delete("billing-lock", account.id);
    return monitor.refresh(account.id, at(min));
  };
  const failed = await refresh(6);
  assert.equal(failed.status, "unauthorized");
  assert.ok(failed.stale);
  assert.deepEqual(failed.metrics, doc.accounts[0].sample?.metrics);
  assert.equal(failed.lastSuccessAt, at(0).toISOString());
  const restored = await refresh(12);
  assert.ok(!JSON.stringify(restored).includes(key));
  assert.ok(!("fingerprint" in restored));
  await refresh(18);
  assert.equal((await monitor.document()).accounts[0].alert.level, "healthy");
  assert.equal(messages.length, 2);
  provider.type = "openrouter";
  assert.equal(await credential(account), undefined);
});

test("Admin saves a Step account and reads the worker's cached usage through the billing API", async t => {
  const { createApplication } = await import("../../src/application-factory.ts");
  const { createFeishuServices } = await import("../../src/application-feishu-services.ts");
  const { InMemoryDatabase } = await import("../../src/testing/in-memory-database.ts");
  const runtime = await createApplication({ databaseFactory: seed => new InMemoryDatabase(seed),
    kvBackend: new InMemoryKVBackend(), queueBackend: "memory", adminBasicAuth: { username: "admin", password: "test-only" } });
  t.after(() => runtime.close());
  const { kvManager: kv, commonPasswordConfigService: passwords, appConfigService: configs, commonLlmConfigService: llm } = runtime.services;
  const key = "synthetic-step-test-key";
  await passwords.upsertItem({ key: "step.test", value: key });
  const config = await llm.getCurrentConfig();
  await llm.updateConfig({ ...config, providers: [...config.providers, {
    key: "step-global", type: "step_coding_plan", label: "Step", enabled: true, baseUrl,
    apiKey: "{{zook.ps.step.test}}", timeoutMs: 60000,
  }] });
  let calls = 0;
  const services = createFeishuServices(kv, passwords, configs, llm, new SecretReferenceResolver(passwords), runtime.logger,
    async (url, options) => {
      assert.equal(String(url), baseUrl + "/usage");
      assert.equal(new Headers(options?.headers).get("Authorization"), "Bearer " + key);
      calls++;
      return Response.json(usage());
    }, ["test-billing-key"]);
  runtime.app.feishuServices = services;
  const headers = { authorization: `Basic ${Buffer.from("admin:test-only").toString("base64")}` };
  const path = "/api/v1/admin/billing-accounts";
  const post = (provider: string) => runtime.app.handle({ method: "POST", path, headers, body: { ...draft, alerts: false, providers: [provider] } });
  assert.equal((await post("unlinked")).statusCode, 400);
  assert.equal((await post("step-global")).statusCode, 200);
  await services.accounts.runDueChecks();
  const result = await runtime.app.handle({ method: "GET", path, headers });
  assert.equal(result.statusCode, 200);
  const doc = result.body.data as Awaited<ReturnType<AccountMonitor["document"]>>;
  const step = doc.accounts.find(a => a.type === "step-plan");
  assert.ok(doc.providerOptions.some(p => p.key === "step-global" && p.accountType === "step-plan"));
  assert.equal(step?.sample?.status, "ok");
  assert.equal(step?.sample?.metrics[0].creditRemaining, 7999999068);
  assert.equal(calls, 1);
  assert.ok(!JSON.stringify(result.body).includes(key));
  assert.ok(!JSON.stringify(runtime.logger.records).includes(key));
});
