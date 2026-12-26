import assert from "node:assert/strict";
import test from "node:test";
import { InMemoryKVBackend, KVManager } from "../../src/infrastructure/kv/kv-manager.ts";
import { AccountStore } from "../../src/modules/billing-accounts/account-store.ts";
import { AccountMonitor } from "../../src/modules/billing-accounts/account-monitor.ts";
import { llmQueryCredential } from "../../src/modules/billing-accounts/llm-query-credential.ts";
import { billingProviderOptions } from "../../src/modules/billing-accounts/provider-links.ts";
import { parseOpenCodeGoUsage, queryOpenCodeGoUsage } from "../../src/modules/billing-accounts/opencode-go-quota.ts";
import { BalanceAlerts } from "../../src/modules/llm-balances/balance-alerts.ts";
import { defaultBalanceConfig } from "../../src/modules/llm-balances/balance-models.ts";
import { IntegrationReceipts } from "../../src/modules/feishu/integration-receipts.ts";
import { SecretReferenceResolver } from "../../src/services/secret-reference-resolver.ts";

function usage() {
  return { usage: {
    rolling: { status: "ok", percent: 0, resetsAt: "2027-01-01T01:00:00.000Z" },
    weekly: { status: "rate-limited", percent: 100, resetsAt: "2027-01-04T00:00:00.000Z" },
    monthly: { status: "ok", percent: 84, resetsAt: "2027-02-01T00:00:00.000Z" },
  } };
}

test("OpenCode Go rejects incomplete meters, unexpected states and bad timestamps", async () => {
  const { usage: meters } = usage();
  for (const invalid of [undefined, { status: "pending" }, { percent: -1 }, { percent: 101 }, { percent: "3" },
    { percent: 0.2 }, { resetsAt: "invalid" }]) {
    const weekly = invalid && { ...meters.weekly, ...invalid };
    const sample = parseOpenCodeGoUsage({ usage: { ...meters, weekly } });
    assert.equal(sample.status, "error");
    assert.deepEqual(sample.metrics, []);
  }
  assert.equal((await queryOpenCodeGoUsage(undefined, async () => assert.fail())).status, "unconfigured");
  for (const status of [401, 403, 429, 500]) {
    const sample = await queryOpenCodeGoUsage("private", async () => new Response("private", { status }));
    assert.equal(sample.status, status === 401 || status === 403 ? "unauthorized" : "error");
    assert.ok(!JSON.stringify(sample).includes("private"));
  }
});

test("Go accounts reuse the linked provider, refresh on schedule and alert per window", async () => {
  const kv = await KVManager.create({ backend: new InMemoryKVBackend() });
  const store = new AccountStore(kv, ["test"]);
  const provider = { type: "opencode_go", key: "go-primary", label: "Go", apiKey: "{{zook.ps.go}}" };
  const options = billingProviderOptions([provider]);
  assert.deepEqual(options, [{ key: "go-primary", label: "Go", accountType: "opencode-go" }]);
  const draft = { name: "Go", type: "opencode-go", providers: [provider.key], alerts: true, warning: 20, critical: 5 };
  for (const invalid of [{ providers: [] }, { credential: "copy" }, { warning: 101 }, { login: {} }]) {
    await assert.rejects(store.save({ ...draft, ...invalid }));
  }
  const account = await store.save(draft);
  await assert.rejects(store.save(draft));
  assert.equal(account.mode, "automatic");
  assert.equal(account.credentialSource, "llm");
  assert.equal(await store.credential(account.id), undefined);
  let key = "private-test-key";
  const resolver = new SecretReferenceResolver({ getValue: async (name: string) => name === "go" ? key : undefined } as any);
  const credential = llmQueryCredential(store, { getCurrentConfig: async () => ({ providers: [provider] }) } as any, resolver);
  const messages: string[] = [];
  const alerts = new BalanceAlerts(kv, { ready: async () => true,
    send: async (text: string) => ({ messageId: String(messages.push(text)) }) } as any, new IntegrationReceipts(kv));
  let requests = 0;
  const monitor = new AccountMonitor(store, kv, { get: async () => defaultBalanceConfig() } as any, alerts, async (url, options) => {
    requests++;
    assert.equal(url, "https://opencode.ai/inference/go/v1/usage");
    assert.equal(options?.redirect, "error");
    assert.equal(new Headers(options?.headers).get("Authorization"), "Bearer " + key);
    if (requests === 2) return new Response(null, { status: 403 });
    const body = usage();
    if (requests > 2) for (const meter of Object.values(body.usage)) Object.assign(meter, { percent: 1, status: "ok" });
    return Response.json(body);
  }, undefined, credential);
  const at = (min: number) => new Date(Date.UTC(2030, 0, 1, 0, min));
  await monitor.runDueChecks(at(0));
  await monitor.runDueChecks(at(1));
  const doc = await monitor.document();
  assert.equal(requests, 1);
  assert.equal(doc.accounts[0].alert.level, "critical");
  assert.equal(doc.accounts[0].credentialConfigured, true);
  assert.deepEqual(doc.accounts[0].sample?.metrics.map(m => [m.remaining, m.resetAt]),
    Object.values(usage().usage).map(m => [100 - m.percent, m.resetsAt]));
  assert.ok(!JSON.stringify(doc).includes(key));
  assert.equal(messages.length, 2);
  assert.match(messages[0], /OpenCode Go.*Weekly quota/);
  assert.match(messages[1], /Monthly quota/);
  key = "rotated-key";
  const refresh = async (minutes: number) => {
    await kv.delete("billing-lock", account.id); // Skip the one-second cooldown when advancing test time.
    return monitor.refresh(account.id, at(minutes));
  };
  const failed = await refresh(6);
  assert.equal(failed.status, "unauthorized");
  assert.ok(failed.stale);
  assert.deepEqual(failed.metrics, doc.accounts[0].sample?.metrics);
  await refresh(12);
  await refresh(18);
  assert.equal((await monitor.document()).accounts[0].alert.level, "healthy");
  assert.equal(messages.length, 4);
  provider.type = "openrouter";
  assert.equal(await credential(account), undefined);
});

test("Admin saves a Go account and reads the worker's cached usage through the billing API", async t => {
  const { createApplication } = await import("../../src/application-factory.ts");
  const { createFeishuServices } = await import("../../src/application-feishu-services.ts");
  const { InMemoryDatabase } = await import("../../src/testing/in-memory-database.ts");
  const runtime = await createApplication({ databaseFactory: seed => new InMemoryDatabase(seed),
    kvBackend: new InMemoryKVBackend(), queueBackend: "memory", adminBasicAuth: { username: "admin", password: "test-only" } });
  t.after(() => runtime.close());
  const { kvManager: kv, commonPasswordConfigService: passwords, appConfigService: configs, commonLlmConfigService: llm } = runtime.services;
  const key = "synthetic-go-test-key";
  await passwords.upsertItem({ key: "go.test", value: key });
  const config = await llm.getCurrentConfig();
  await llm.updateConfig({ ...config, providers: [...config.providers, {
    key: "go", type: "opencode_go", label: "Go", enabled: true, baseUrl: "https://opencode.ai/inference/go/openai/v1",
    apiKey: "{{zook.ps.go.test}}", timeoutMs: 60000,
  }] });
  let calls = 0;
  const services = createFeishuServices(kv, passwords, configs, llm, new SecretReferenceResolver(passwords), runtime.logger,
    async (url, options) => {
      assert.equal(String(url), "https://opencode.ai/inference/go/v1/usage");
      assert.equal(new Headers(options?.headers).get("Authorization"), "Bearer " + key);
      calls++;
      return Response.json(usage());
    }, ["test-billing-key"]);
  runtime.app.feishuServices = services;
  const headers = { authorization: `Basic ${Buffer.from("admin:test-only").toString("base64")}` };
  const path = "/api/v1/admin/billing-accounts";
  const body = { name: "Go", type: "opencode-go", alerts: false, warning: 20, critical: 5 };
  const post = (provider: string) => runtime.app.handle({ method: "POST", path, headers, body: { ...body, providers: [provider] } });
  assert.equal((await post("unlinked")).statusCode, 400);
  assert.equal((await post("go")).statusCode, 200);
  await services.accounts.runDueChecks();
  const result = await runtime.app.handle({ method: "GET", path, headers });
  assert.equal(result.statusCode, 200);
  const doc = result.body.data as Awaited<ReturnType<AccountMonitor["document"]>>;
  const go = doc.accounts.find(a => a.type === "opencode-go");
  assert.equal(go?.sample?.status, "ok");
  assert.equal(go?.sample?.metrics.length, 3);
  assert.equal(calls, 1);
  assert.ok(!JSON.stringify(result.body).includes(key));
  assert.ok(!JSON.stringify(runtime.logger.records).includes(key));
});
