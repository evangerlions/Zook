import assert from "node:assert/strict";
import test from "node:test";
import { InMemoryKVBackend, KVManager } from "../../src/infrastructure/kv/kv-manager.ts";
import { VolcengineAgentPlanProvider } from "../../src/services/volcengine-agent-plan-provider.ts";
import { AliyunTokenPlanProvider } from "../../src/services/aliyun-token-plan-provider.ts";
import { BaiOpenAICompatibleProvider } from "../../src/services/bai-openai-compatible-provider.ts";
import type { CommonLlmConfigService } from "../../src/services/common-llm-config.service.ts";
import { LLMManager } from "../../src/services/llm-manager.ts";
import { isLlmBalanceFailure } from "../../src/services/llm-balance-failure.ts";
import { LlmRouteCircuitBreakerService } from "../../src/services/llm-route-circuit-breaker.service.ts";
import { LlmRouteCircuitRecoveryService } from "../../src/services/llm-route-circuit-recovery.service.ts";
import { ApplicationError } from "../../src/shared/errors.ts";

const plan = "bailian_token_plan";
const ark = "volcengine_agent_plan";
const arkQuota = "QuotaExceeded.AgentPlanQuotaExceeded";
const main = "primary";
const backup = "backup";
const trigger = ref("trigger");

function ref(modelKey: string, provider = main, operation: "chat" | "embedding" = "chat") {
  return { modelKey, provider, providerModel: modelKey, operation };
}

function model(modelKey: string, provider = main, kind: "chat" | "embedding" = "chat", enabled = true) {
  return { key: modelKey, label: modelKey, kind, strategy: "auto", routes: [
    { provider, providerModel: modelKey, enabled, weight: 100 },
  ] };
}

function provider(key: string, type: string) {
  return { key, type, label: key, enabled: true, baseUrl: "https://example.invalid/v1", apiKey: "test", timeoutMs: 1000 };
}

async function fixture(planProvider = plan) {
  let now = new Date("2030-01-01T00:00:00Z");
  const revision = 1;
  const kv = await KVManager.create({ backend: new InMemoryKVBackend() });
  const circuit = new LlmRouteCircuitBreakerService(kv, { now: () => now });
  const config = {
    enabled: true,
    defaultModelKey: "trigger",
    routeCircuitBreaker: { enabled: true },
    providers: [provider(main, "bai"), provider(backup, "bai"), provider(planProvider, planProvider)],
    models: [
      model("trigger"), model("healthy"), model("failed"), model("disabled", main, "chat", false),
      model("embedding", main, "embedding"), model("separate", backup),
      model("plan-trigger", planProvider), model("other-plan", planProvider),
    ],
  };
  const configService = {
    async getRuntimeConfig() { return config; },
    async getRuntimeConfigSnapshot() { return { config, revision }; },
  } as unknown as CommonLlmConfigService;
  return {
    circuit, kv, configService, config,
    advance(time = "2030-01-01T01:00:00Z") { now = new Date(time); },
  };
}

function upstreamError(code: string, status: number) {
  return Response.json({ error: { code, message: "private upstream message" } }, { status });
}

const request = (modelKey: string) => ({
  modelKey,
  messages: [{ role: "user" as const, content: "Reply OK" }],
  usageOwner: { appId: "app", userId: "user" },
  providerOptions: { zookLogBodyMode: "suppress" },
});

test("non-stream BAI quota failure opens the route and runs one cross-instance deduplicated chat sweep", async () => {
  const { circuit, kv, configService } = await fixture();
  const calls: string[] = [];
  const adapter = new BaiOpenAICompatibleProvider({
    fetchImplementation: async (_url, init) => {
      const { model: upstreamModel } = JSON.parse(String(init?.body));
      calls.push(upstreamModel);
      if (upstreamModel === "trigger") return upstreamError("insufficient_user_quota", 400);
      if (upstreamModel === "failed") return upstreamError("upstream_error", 503);
      return Response.json({ choices: [{ message: { content: "OK" } }] });
    },
  });
  const recovery = new LlmRouteCircuitRecoveryService(configService, circuit, { bai: adapter });
  const replica = new LlmRouteCircuitRecoveryService(configService, new LlmRouteCircuitBreakerService(kv), { bai: adapter });
  let sweep: Promise<unknown> | undefined;
  const manager = new LLMManager({ bai: adapter }, {}, {
    commonLlmConfigService: configService,
    llmRouteCircuitBreaker: circuit,
    onLlmProviderBalanceFailure: (event) => {
      sweep = Promise.all([recovery.sweepProviderBalance(event), replica.sweepProviderBalance(event)]);
    },
  });
  await assert.rejects(manager.complete(request("trigger")), { code: "LLM_PROVIDER_REQUEST_FAILED" });
  assert.equal(await circuit.isOpen(trigger, true), true);
  assert.ok(sweep);
  await sweep;
  assert.deepEqual(calls, ["trigger", "healthy", "failed"]);
  assert.equal(await circuit.isOpen(ref("failed"), true), true);
  assert.equal(await circuit.isOpen(ref("healthy"), true), false);
  assert.equal(await circuit.isOpen(ref("embedding", main, "embedding"), true), false);
  assert.equal(await circuit.isOpen(ref("separate", backup), true), false);
});

for (const { key, Adapter, quota } of [
  { key: plan, Adapter: AliyunTokenPlanProvider, quota: "insufficient_quota" },
  { key: ark, Adapter: VolcengineAgentPlanProvider, quota: arkQuota },
]) {
  const plan = key;
  test(`${plan} quota failure opens immediately and checks enabled chat routes on that instance`, async () => {
    const { circuit, configService, config, advance } = await fixture(plan);
    const planBackup = "token-plan-backup";
    config.providers.push(provider(planBackup, plan));
    config.models.push(
      model("healthy-plan", plan),
      model("disabled-plan", plan, "chat", false),
      model("embedding-plan", plan, "embedding"),
      model("separate-plan", planBackup),
    );
    const calls: string[] = [];
    let quotaAvailable = false;
    const adapter = new Adapter({
      fetchImplementation: async (_url, init) => {
        const { model: upstreamModel } = JSON.parse(String(init?.body));
        calls.push(upstreamModel);
        if (!quotaAvailable && upstreamModel !== "healthy-plan") {
          return upstreamError(quota, 429);
        }
        return Response.json({ choices: [{ message: { content: "OK" } }] });
      },
    });
    const recovery = new LlmRouteCircuitRecoveryService(configService, circuit, { [plan]: adapter });
    let sweep: Promise<void> | undefined;
    const manager = new LLMManager({ [plan]: adapter }, {}, {
      commonLlmConfigService: configService,
      llmRouteCircuitBreaker: circuit,
      onLlmProviderBalanceFailure: (event) => { sweep = recovery.sweepProviderBalance(event); },
    });
    await assert.rejects(async () => {
      for await (const _ of manager.stream(request("plan-trigger"))) { /* Upstream rejects first. */ }
    }, (error: unknown) => {
      assert.equal(isLlmBalanceFailure(plan, error), true);
      assert.doesNotMatch(JSON.stringify(error), /private upstream message/);
      return true;
    });
    const failed = ref("plan-trigger", plan);
    const sibling = ref("other-plan", plan);
    const status = await circuit.getRuntimeStatus(failed, true);
    assert.equal(status.state, "open");
    assert.ok(sweep);
    await sweep;
    assert.deepEqual(calls, ["plan-trigger", "other-plan", "healthy-plan"]);
    assert.equal(await circuit.isOpen(sibling, true), true);
    for (const untouched of [
      ref("healthy-plan", plan), ref("disabled-plan", plan),
      ref("embedding-plan", plan, "embedding"), ref("separate-plan", planBackup),
    ]) {
      assert.equal(await circuit.isOpen(untouched, true), false);
    }

    advance();
    assert.deepEqual(await recovery.runDueRecoveries(), { attempted: 2, restored: 0, failed: 2 });
    assert.ok((await circuit.getRuntimeStatus(sibling, true)).nextRecoveryAt);
    quotaAvailable = true;
    advance("2030-01-01T02:00:00Z");
    assert.deepEqual(await recovery.runDueRecoveries(), { attempted: 2, restored: 2, failed: 0 });
    assert.equal(await circuit.isOpen(failed, true), false);
    assert.equal(await circuit.isOpen(sibling, true), false);
  });
}

test("ordinary Bailian 429 and quota codes on other adapters do not trigger balance isolation", () => {
  const error = (provider: string, statusCode: number, errorCode: string) =>
    new ApplicationError(502, "LLM_PROVIDER_REQUEST_FAILED", "insufficient_quota", { provider, statusCode, errorCode });
  assert.equal(isLlmBalanceFailure(plan, error(plan, 429, "rate_limit_exceeded")), false);
  assert.equal(isLlmBalanceFailure(plan, error(plan, 403, "insufficient_quota")), false);
  assert.equal(isLlmBalanceFailure("bailian", error("bailian", 429, "insufficient_quota")), false);
});

test("Ark generic quota and rate-limit responses leave the provider sweep idle", async () => {
  const { circuit, configService } = await fixture(ark);
  let responseCode = "QuotaExceeded";
  let sweeps = 0;
  const adapter = new VolcengineAgentPlanProvider({
    fetchImplementation: async () => upstreamError(responseCode, 429),
  });
  const manager = new LLMManager({ [ark]: adapter }, {}, {
    commonLlmConfigService: configService,
    llmRouteCircuitBreaker: circuit,
    onLlmProviderBalanceFailure: () => { sweeps++; },
  });
  await assert.rejects(manager.complete(request("plan-trigger")), { code: "LLM_PROVIDER_REQUEST_FAILED" });
  responseCode = "ModelAccountRpmRateLimitExceeded";
  await assert.rejects(manager.complete(request("plan-trigger")), { code: "LLM_PROVIDER_REQUEST_FAILED" });
  assert.equal(sweeps, 0);
  assert.equal(await circuit.isOpen(ref("plan-trigger", ark), true), false);
  assert.equal(await circuit.isOpen(ref("other-plan", ark), true), false);
});

test("a probe's failure cannot open a route after credential rotation", async () => {
  const { circuit, configService, config } = await fixture();
  const adapter = new BaiOpenAICompatibleProvider({
    fetchImplementation: async () => {
      config.providers[0] = { ...config.providers[0]!, apiKey: "rotated" };
      return upstreamError("insufficient_user_quota", 400);
    },
  });
  const recovery = new LlmRouteCircuitRecoveryService(configService, circuit, { bai: adapter });
  await recovery.sweepProviderBalance({ route: trigger, revision: 1, providerConfig: config.providers[0]! });
  assert.equal(await circuit.isOpen(ref("healthy"), true), false);
});

test("non-stream adapter passes the sweep cancellation signal to fetch", async () => {
  const cancellation = new AbortController();
  const adapter = new BaiOpenAICompatibleProvider({
    fetchImplementation: async (_url, init) => {
      cancellation.abort();
      init?.signal?.throwIfAborted();
      assert.fail("Fetch must observe the caller cancellation");
    },
  });
  await assert.rejects(adapter.complete({
    messages: [],
    signal: cancellation.signal,
    model: { provider: main, modelKey: "trigger", resolvedModelKey: "trigger", providerModel: "trigger",
      providerConfig: { baseUrl: "https://example.invalid/v1", apiKey: "test", timeoutMs: 1000 } },
  }), { name: "AbortError" });
});

test("Bailian quota on a scheduled recovery respects an Admin reset in flight", async () => {
  const { circuit, configService, advance } = await fixture();
  const route = ref("plan-trigger", plan);
  await circuit.openForBalanceFailure(route);
  advance();
  const adapter = new AliyunTokenPlanProvider({
    fetchImplementation: async () => {
      await circuit.resetRoute(route);
      return upstreamError("insufficient_quota", 429);
    },
  });
  const recovery = new LlmRouteCircuitRecoveryService(configService, circuit, { [plan]: adapter });
  assert.deepEqual(await recovery.runDueRecoveries(), { attempted: 0, restored: 0, failed: 0 });
  assert.equal(await circuit.isOpen(route, true), false);
});

test("Bailian confirmation treats exhausted quota as conclusive and schedules recovery", async () => {
  const { circuit, configService } = await fixture();
  const route = ref("plan-trigger", plan);
  for (let i = 0; i < 4; i++) await circuit.recordPreFirstChunkFailure(route, "user", true, "timeout");
  let calls = 0;
  const adapter = new AliyunTokenPlanProvider({
    fetchImplementation: async () => {
      calls++;
      return upstreamError("insufficient_quota", 429);
    },
  });
  const recovery = new LlmRouteCircuitRecoveryService(configService, circuit, { [plan]: adapter });
  await recovery.confirmRoute(route);
  const status = await circuit.getRuntimeStatus(route, true);
  assert.equal(status.state, "open");
  assert.ok(status.nextRecoveryAt);
  assert.equal(calls, 1);
});
