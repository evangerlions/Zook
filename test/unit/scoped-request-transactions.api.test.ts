import { graceMs, purgeDueAccounts } from "../../src/modules/ai-novel/account-deletion.ts";
import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import test from "node:test";
import { usesScopedRequestTransactions } from "../../src/app/scoped-request-transactions.ts";
import { LearningRouteService } from "../../src/modules/lighttick/learning/learning-route.service.ts";
import { LearningWorkService } from "../../src/modules/lighttick/learning/learning-work.service.ts";
import { NativeLearningService } from "../../src/modules/lighttick/learning/native-learning.service.ts";
import type { LLMProvider } from "../../src/services/llm-manager.ts";
import type { HttpRequest, HttpResponse } from "../../src/shared/types.ts";
import { createApplication } from "../support/create-test-application.ts";
import { decodeCreditsFixture, encryptCreditsFixture } from "../support/credits-http-runtime.ts";
import { routeFixture } from "../support/learning-route-fixture.ts";

const appRoot = "/api/v1/ai_novel";
const adminRoot = "/api/v1/admin/apps/ai_novel";
const grantRoot = `${adminRoot}/credit-grants`;
const discoveryPath = "/api/v1/lighttick/reading/discovery";
const localGenerationPath = "/api/v1/lighttick/ai/local-generations";
type Runtime = Awaited<ReturnType<typeof createApplication>>;
const logEncryptionKeys = { logk_d5872ff066b8450b9aeed1c53f0df7f1: Buffer.from("0123456789abcdef0123456789abcdef").toString("base64") };

function pausePoint() {
  const entered = Promise.withResolvers<void>();
  const gate = Promise.withResolvers<void>();
  return {
    entered: entered.promise,
    release: gate.resolve,
    async wait() {
      entered.resolve();
      await gate.promise;
    },
  };
}

async function assertResponseWhilePaused(
  runtime: Runtime,
  pause: ReturnType<typeof pausePoint>,
  pending: Promise<HttpResponse<unknown>>,
  concurrentRequest: HttpRequest = { method: "GET", path: `${appRoot}/public/config`, headers: {} },
) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${concurrentRequest.path} could not get the shared lock`)), 2000);
  });
  try {
    await Promise.race([pause.entered, pending.then(response =>
      assert.fail(`Request finished with HTTP ${response.statusCode} before reaching the pause point`)), deadline]);
    const response = await Promise.race([runtime.app.handle(concurrentRequest), deadline]);
    assert.equal(response.statusCode, 200);
  } finally {
    clearTimeout(timer);
    pause.release();
    await pending;
  }
  return pending;
}

async function signedInAiNovelHeaders(runtime: Runtime) {
  const { services } = runtime;
  await services.appRegistryService.ensureMembership("ai_novel", "user_alice");
  const token = services.tokenService.issueAccessToken("user_alice", "ai_novel");
  return { Authorization: `Bearer ${token}`, "X-App-Id": "ai_novel" };
}

function deleteAccountRequest(headers: Record<string, string>): HttpRequest {
  return { method: "POST", path: "/api/v1/users/me/delete", headers, body: { appId: "ai_novel", confirmation: "DELETE" } };
}

test("slow encrypted chat and embeddings leave the shared lock available and still settle usage", async t => {
  const chat = pausePoint();
  const embedding = pausePoint();
  const usage = { promptTokens: 10_000, completionTokens: 1000, totalTokens: 11_000 };
  const provider: LLMProvider = {
    async complete({ model }) {
      await chat.wait();
      return { provider: model.provider, modelKey: model.modelKey, providerModel: model.providerModel,
        text: "The pier was empty.", finishReason: "stop", usage };
    },
    async *stream() { throw new Error("This fixture expects non-streaming chat"); },
  };
  const runtime = await createApplication({
    llmProviders: { bailian: provider },
    embeddingProviders: { bailian: { async embed({ model }) {
      await embedding.wait();
      return { provider: model.provider, modelKey: model.modelKey, providerModel: model.providerModel,
        vectors: [{ index: 0, embedding: [0.1, 0.2] }],
        usage: { promptTokens: 10_000, completionTokens: 0, totalTokens: 10_000 } };
    } } },
    logEncryptionKeys,
  });
  try {
    const { services } = runtime;
    const headers = { ...await signedInAiNovelHeaders(runtime), "X-App-Region": "CN" };
    await services.commonLlmConfigService.updateConfig({
      enabled: true, defaultModelKey: "qwen3.6-plus",
      providers: [{ key: "bailian", label: "Fixture", enabled: true, apiKey: "fixture-only", baseUrl: "https://fixture.invalid", timeoutMs: 5000 }],
      models: [
        { key: "qwen3.6-plus", label: "Chat", kind: "chat", strategy: "fixed", routes: [{ provider: "bailian", providerModel: "fixture-chat", enabled: true, weight: 100 }] },
        { key: "text-embedding-v4", label: "Embedding", kind: "embedding", strategy: "fixed", routes: [{ provider: "bailian", providerModel: "fixture-embedding", enabled: true, weight: 100 }] },
      ],
    });
    await services.aiNovelModelPointPricingConfigService.updateConfig({
      schemaVersion: 1, tokensPerPoint: 10_000,
      models: [
        { modelKey: "qwen3.6-plus", inputPointsPerMillionTokens: 100, outputPointsPerMillionTokens: 650 },
        { modelKey: "text-embedding-v4", inputPointsPerMillionTokens: 20, outputPointsPerMillionTokens: 0 },
      ],
    });
    const regionTransaction = new AsyncLocalStorage<boolean>();
    const { database } = runtime;
    const transaction = database.withAppUserDataTransaction.bind(database);
    t.mock.method(database, "withAppUserDataTransaction", (appId: string, userId: string, work: () => unknown) =>
      transaction(appId, userId, () => regionTransaction.run(true, work)));
    const insertAudit = database.insertAuditLog.bind(database);
    const regionAuditTransactions: boolean[] = [];
    t.mock.method(database, "insertAuditLog", (record: Parameters<typeof insertAudit>[0]) => {
      if (record.action === "app_user.account_region.finalize") {
        regionAuditTransactions.push(regionTransaction.getStore() === true);
      }
      return insertAudit(record);
    });
    const badEnvelope = await runtime.app.handle({
      method: "POST", path: `${appRoot}/ai/chat-completions`, headers,
      body: { ...encryptCreditsFixture({}), keyId: "unknown-key" },
    });
    assert.equal(badEnvelope.statusCode, 400);
    assert.equal((await database.findAppUser("ai_novel", "user_alice"))?.accountRegion, "UNKNOWN");
    assert.deepEqual(regionAuditTransactions, []);
    const balance = () => services.aiNovelLlmService.creditsFlow.credits.balanceMicros("user_alice");
    const cases = [
      { route: "chat-completions", pause: chat, input: { stream: false, scene_key: "chat_compaction", messages: [{ role: "user", content: "Compact the pier scene." }] }, debitMicros: 1_650_000n },
      { route: "embeddings", pause: embedding, input: { scene_key: "summary_embed", input: ["The pier"] }, debitMicros: 200_000n },
    ];
    for (const { route, pause, input, debitMicros } of cases) {
      await t.test(route, async () => {
        const before = await balance();
        const pending = runtime.app.handle({ method: "POST", path: `${appRoot}/ai/${route}`, headers, body: encryptCreditsFixture(input) });
        const response = await assertResponseWhilePaused(runtime, pause, pending);
        assert.equal(response.statusCode, 200);
        assert.equal(decodeCreditsFixture(response.body as Record<string, unknown>).code, "OK");
        assert.equal(BigInt(before.remainingMicros) - BigInt((await balance()).remainingMicros), debitMicros);
      });
    }
    assert.deepEqual(regionAuditTransactions, [true], "First region update and its audit must share a short transaction");
  } finally {
    await runtime.close();
  }
});

test("a moderation call cannot restore blocked text after the authenticated account is deleted", async () => {
  const pause = pausePoint();
  let waitForDeletion = false;
  const runtime = await createApplication({
    logEncryptionKeys,
    llmProviders: { bailian: {
      async complete({ model }) {
        if (waitForDeletion) await pause.wait();
        return { provider: model.provider, modelKey: model.modelKey, providerModel: model.providerModel, text: "",
          toolCalls: [{ id: "decision-1", name: "submit_content_safety_decision", input: { decision: "block", category: "other" } }] };
      },
      async *stream() { throw new Error("This fixture expects non-streaming moderation"); },
    } },
  });
  try {
    const headers = await signedInAiNovelHeaders(runtime);
    const { services } = runtime;
    await services.commonLlmConfigService.updateConfig({
      enabled: true, defaultModelKey: "qwen3.6-plus",
      providers: [{ key: "bailian", label: "Fixture", enabled: true, apiKey: "fixture-only", baseUrl: "https://fixture.invalid", timeoutMs: 5000 }],
      models: [{ key: "qwen3.6-plus", label: "Moderation", kind: "chat", strategy: "fixed", routes: [{ provider: "bailian", providerModel: "fixture-moderation", enabled: true, weight: 100 }] }],
    });
    const config = await services.commonContentSafetyConfigService.getCurrentConfig();
    await services.commonContentSafetyConfigService.updateConfig({
      ...config, enabled: true, keyword: { enabled: false, rules: [] },
      llm: { ...config.llm, enabled: true, useJev: false, modelKey: "qwen3.6-plus", timeoutMs: 5000 },
    });
    const invokeChat = (requestId: string) => runtime.app.handle({
      method: "POST", path: `${appRoot}/ai/chat-completions`, headers, requestId,
      body: encryptCreditsFixture({
        scene_key: "chat_compaction", messages: [{ role: "user", content: "Synthetic moderation fixture" }],
        context: { userId: "fake-user", requestId: "fake-request" },
      }),
    });
    const first = await invokeChat("before-deletion");
    assert.equal(decodeCreditsFixture(first.body as Record<string, unknown>).code, "AI_INPUT_CONTENT_SENSITIVE");
    const records = () => runtime.database.listContentSafetyCheckRecords({ appId: "ai_novel" });
    assert.deepEqual((await records()).map(row => [row.userId, row.requestId]), [["user_alice", "before-deletion"]]);
    assert.equal(runtime.database.aiNovelDailyStatistics.length, 0);
    waitForDeletion = true;
    const late = await assertResponseWhilePaused(runtime, pause, invokeChat("after-deletion"), deleteAccountRequest(headers));
    assert.equal(decodeCreditsFixture(late.body as Record<string, unknown>).code, "AI_INPUT_CONTENT_SENSITIVE");
    // During grace, keep the earlier record but reject the late write.
    assert.deepEqual((await records()).map(row => row.requestId), ["before-deletion"]);
    await purgeDueAccounts(runtime.database, runtime.logger, new Date(Date.now() + graceMs + 1000));
    assert.deepEqual(await records(), []);
  } finally {
    await runtime.close();
  }
});

test("a late quota denial cannot recreate a conversation after account deletion", async t => {
  const runtime = await createApplication({ logEncryptionKeys });
  try {
    const headers = await signedInAiNovelHeaders(runtime);
    const pause = pausePoint();
    t.mock.method(runtime.services.aiNovelLlmService.creditsFlow.credits, "beginWithTier", async () => {
      await pause.wait();
      return { status: "quota_insufficient", tier: "free" };
    });
    const pending = runtime.app.handle({
      method: "POST", path: `${appRoot}/ai/chat-completions`, headers,
      body: encryptCreditsFixture({ scene_key: "write_turn", stream: false, messages: [{ role: "user", content: "Synthetic writing fixture" }] }),
    });
    const response = await assertResponseWhilePaused(runtime, pause, pending, deleteAccountRequest(headers));
    assert.equal(decodeCreditsFixture(response.body as Record<string, unknown>).code, "AINOVEL_QUOTA_INSUFFICIENT");
    assert.deepEqual(await runtime.database.aiNovelConversationStore.list({ appId: "ai_novel", userId: "user_alice" }), []);
  } finally {
    await runtime.close();
  }
});

test("credit balance, Admin reports and grants wait outside the shared lock", async t => {
  const runtime = await createApplication({ adminBasicAuth: { username: "fixture-admin", password: "fixture-only" } });
  try {
    const { services } = runtime;
    await services.appRegistryService.ensureMembership("ai_novel", "user_alice");
    const productHeaders = { Authorization: `Bearer ${services.tokenService.issueAccessToken("user_alice", "ai_novel")}`, "X-App-Id": "ai_novel" };
    const login = await runtime.app.handle({ method: "POST", path: "/api/v1/admin/auth/login", headers: {}, body: { username: "fixture-admin", password: "fixture-only" } });
    assert.equal(login.statusCode, 200);
    const adminHeaders = { cookie: login.headers!["Set-Cookie"]! };
    const store = runtime.database.aiNovelCreditsStore;
    const cases = [
      { method: "GET", path: `${appRoot}/credits`, operation: "transact", headers: productHeaders },
      { method: "GET", path: `${adminRoot}/usage`, operation: "readUsageReport", headers: adminHeaders },
      { method: "GET", path: `${grantRoot}/users`, operation: "searchUsers", headers: adminHeaders, query: { field: "uid", query: "user_alice" } },
      { method: "GET", path: grantRoot, operation: "listAdminGrants", headers: adminHeaders },
      { method: "POST", path: grantRoot, operation: "transact", headers: adminHeaders, body: { uid: "user_alice", points: 5, idempotencyKey: "scoped-grant" } },
    ] as const;
    for (const { operation, ...request } of cases) {
      await t.test(`${request.method} ${request.path}`, async sub => {
        const pause = pausePoint();
        const original = store[operation].bind(store) as (...args: unknown[]) => Promise<unknown>;
        sub.mock.method(store, operation, async (...args: unknown[]) => {
          await pause.wait();
          return original(...args);
        });
        assert.equal((await assertResponseWhilePaused(runtime, pause, runtime.app.handle(request))).statusCode, 200);
      });
    }
  } finally {
    await runtime.close();
  }
});

test("Admin search test and LightTick discovery leave the shared lock available", async t => {
  const credentials = { username: "fixture-admin", password: "fixture-only" };
  const runtime = await createApplication({ adminBasicAuth: credentials, lighttickEnabled: true });
  try {
    await t.test("Admin search", async sub => {
      const pause = pausePoint();
      sub.mock.method(runtime.services.aiNovelLlmService.webSearch!, "executeAdminTest", async () => {
        await pause.wait();
        return { status: "completed", results: [] };
      });
      const path = `${adminRoot}/web-search/test`;
      assert.equal((await runtime.app.handle({ method: "POST", path, headers: {}, body: {} })).statusCode, 401);
      const basic = Buffer.from(`${credentials.username}:${credentials.password}`).toString("base64");
      const pending = runtime.app.handle({ method: "POST", path, headers: { authorization: `Basic ${basic}` }, body: { query: "Reference", region: "CN" } });
      assert.deepEqual((await assertResponseWhilePaused(runtime, pause, pending)).body.data, { status: "completed", resultCount: 0 });
    });
    await t.test("LightTick discovery", async sub => {
      const pause = pausePoint();
      await runtime.services.appRegistryService.ensureMembership("lighttick", "user_alice");
      const result = { basis: "search_only", candidates: [], query_used: "Reading", searched_at: "2026-01-01T00:00:00Z" };
      sub.mock.method(runtime.services.lighttickRuntime.readingDiscovery!, "discover", async () => {
        await pause.wait();
        return result;
      });
      const token = runtime.services.tokenService.issueAccessToken("user_alice", "lighttick");
      const pending = runtime.app.handle({ method: "POST", path: discoveryPath,
        headers: { authorization: `Bearer ${token}`, "X-App-Id": "lighttick" }, body: { query: "Reading" } });
      assert.deepEqual((await assertResponseWhilePaused(runtime, pause, pending)).body.data, result);
    });
  } finally {
    await runtime.close();
  }
});

test("LightTick browser course search leaves the shared request lock available during prepare", async () => {
  const runtime = await createApplication({ lighttickEnabled: true });
  try {
    const { services, queue } = runtime;
    await services.appRegistryService.ensureMembership("lighttick", "user_alice");
    const lighttick = services.lighttickRuntime;
    lighttick.nativeLearning = new NativeLearningService(lighttick.repository, true);
    const pause = pausePoint();
    lighttick.learningWork = new LearningWorkService(new LearningRouteService(lighttick.nativeLearning), queue, undefined, undefined, {
      async find(title) {
        assert.equal(title, "Statistics");
        await pause.wait();
        return { status: "no_matches", candidates: [] };
      },
    });
    const token = services.tokenService.issueAccessToken("user_alice", "lighttick");
    const pending = runtime.app.handle({ method: "POST", path: localGenerationPath,
      headers: { authorization: `Bearer ${token}`, "X-App-Id": "lighttick", "Idempotency-Key": "scoped-course-prepare" },
      body: { scene: "learning_route", input: { route_id: "plan-scoped-course", base_revision: 0,
        brief: { ...routeFixture().brief, title: "Statistics" } } },
    });
    const response = await assertResponseWhilePaused(runtime, pause, pending);
    assert.equal(response.statusCode, 200);
    assert.equal(response.body.data.scene, "learning_route");
  } finally {
    await runtime.close();
  }
});

test("nearby writes and unsupported methods retain the default transaction policy", () => {
  for (const [method, path] of [
    ["POST", `${appRoot}/credits`],
    ["GET", `${appRoot}/ai/chat-completions`],
    ["PUT", `${adminRoot}/web-search`],
    ["POST", `${adminRoot}/web-search/revisions/1/restore`],
    ["POST", `${grantRoot}/users`],
    ["POST", `${adminRoot}/usage`],
    ["POST", "/api/v1/lighttick/reading/articles"],
    ["GET", localGenerationPath],
    ["POST", `${localGenerationPath}/localgen-${"a".repeat(40)}/result`],
    ["POST", `${localGenerationPath}/localgen-${"a".repeat(40)}/cancel`],
  ]) {
    assert.equal(usesScopedRequestTransactions({ method, path }), false, `${method} ${path}`);
  }
});
