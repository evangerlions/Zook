import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer, type IncomingHttpHeaders } from "node:http";
import test from "node:test";
import { createApplication } from "../support/create-test-application.ts";
import { InMemoryKVBackend, KVManager } from "../../src/infrastructure/kv/kv-manager.ts";
import { LLM_PROVIDER_TYPES } from "../../src/shared/llm-provider-type.ts";
import type { LlmUpstreamHeaderConfig } from "../../src/shared/llm-upstream-header-config.ts";
import { LlmUpstreamIdentityKey, prepareLlmUpstreamHeaders } from "../../src/services/llm-upstream-headers.ts";
import { importBaiConfig, BAI_API_KEY_PASSWORD_KEY } from "../../src/services/bai-config.ts";
import { importAliyunTokenPlanConfig, ALIYUN_TOKEN_PLAN_PASSWORD_KEY } from "../../src/services/aliyun-token-plan-config.ts";
import { importVolcengineAgentPlanConfig, VOLCENGINE_AGENT_PLAN_PASSWORD_KEY } from "../../src/services/volcengine-agent-plan-config.ts";
import { completeRequiredToolViaStream } from "../../src/modules/ai-novel/ai-novel-required-tool-completer.ts";
import { parseLlmConfigText, serializeLlmDraft } from "../../apps/admin-web/app/lib/llm-config.ts";

const ADMIN_PATH = "/api/v1/admin/apps/common/llm-service";
const BASIC = "Basic " + Buffer.from("admin:AdminPass123!").toString("base64");
const SYNTHETIC_API_KEY = "loopback-example-key";
const MESSAGE = "fixture prose never in headers";
const IDs = { did: "raw-fixture-did", userId: "raw-fixture-user", requestId: "raw-fixture-request", sessionId: "raw-fixture-session", turnId: "raw-fixture-turn" };
const TURN_STARTED = 1_798_194_560_123;
const NEW_HEADER_NAMES = [
  "originator", "session-id", "thread-id", "x-client-request-id",
  "x-codex-window-id", "x-codex-turn-metadata", "x-codex-exclude", "x-codex-exclude-stream-fields",
];
// Deprecated Zook aliases and unimplemented Codex control/diagnostic names must not leak.
const OMITTED_CODEX_HEADERS = [
  "x-zook-turn-metadata", "x-zook-window-id", "x-zook-upstream-attempt-id", "x-codex-upstream-attempt-id", "x-codex-diagnostic-id",
  "x-codex-beta-features",
];

test("Admin versioned policy controls real loopback wire for all registered adapter types", async (t) => {
  const calls: Array<{ headers: IncomingHttpHeaders; url: string | undefined; model: string }> = [];
  const providerMock = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString());
    calls.push({ headers: request.headers, url: request.url, model: body.model });
    if (request.url?.endsWith("/embeddings")) {
      response.setHeader("Content-Type", "application/json");
      response.end(JSON.stringify({ data: [{ index: 0, embedding: [0.1] }] }));
    } else if (body.stream) {
      response.setHeader("Content-Type", "text/event-stream");
      const retry = body.messages?.some((message: { content?: string }) => message.content?.includes("You must now call submit_result"));
      const choice = retry
        ? { delta: { tool_calls: [{ index: 0, id: "call-fixture", function: { name: "submit_result", arguments: '{"ok":true}' } }] }, finish_reason: "tool_calls" }
        : { delta: { content: "OK" }, finish_reason: "stop" };
      response.end(`data: ${JSON.stringify({ choices: [choice] })}\n\ndata: [DONE]\n\n`);
    } else {
      response.setHeader("Content-Type", "application/json");
      response.end('{"choices":[{"message":{"content":"OK"},"finish_reason":"stop"}]}');
    }
  });
  providerMock.listen(0, "127.0.0.1");
  await once(providerMock, "listening");
  t.after(() => { providerMock.closeAllConnections(); providerMock.close(); });
  const address = providerMock.address();
  assert.ok(address && typeof address !== "string");
  const baseUrl = `http://127.0.0.1:${address.port}/v1`;
  const runtime = await createApplication({ adminBasicAuth: { username: "admin", password: "AdminPass123!" } });
  const providerTypes = [...LLM_PROVIDER_TYPES, "openrouter"];
  const providerKey = (index: number) => `fixture-${index + 1}`;
  const chatKey = (index: number) => `chat-${index + 1}`;
  const embeddingProviderIndices = [0, 1, 3];
  const makeRoute = (index: number) => ({
    provider: providerKey(index), providerModel: `upstream-${index + 1}`, enabled: true, weight: 100,
  });
  const config = {
    enabled: true,
    defaultModelKey: chatKey(0),
    providers: providerTypes.map((type, index) => ({
      type, key: providerKey(index), label: `Mock ${index + 1}`, apiKey: SYNTHETIC_API_KEY,
      baseUrl, enabled: true, timeoutMs: 3000,
    })),
    models: [
      ...providerTypes.map((_, index) => ({ key: chatKey(index), label: chatKey(index), kind: "chat", strategy: "fixed", routes: [makeRoute(index)] })),
      ...embeddingProviderIndices.map((index) => ({ key: `embed-${index + 1}`, label: `embed-${index + 1}`, kind: "embedding", strategy: "fixed", routes: [makeRoute(index)] })),
    ],
  };
  const admin = (method: "GET" | "PUT" | "POST", path = ADMIN_PATH, body?: object, authorized = true) =>
    runtime.app.handle({ method, path, headers: authorized ? { authorization: BASIC } : {}, ...(body ? { body } : {}) });
  const request = (modelKey: string, requestId = IDs.requestId) => ({
    modelKey,
    messages: [{ role: "user" as const, content: MESSAGE }],
    usageOwner: { appId: "ai_novel", userId: IDs.userId },
    routingIdentity: { did: IDs.did, uid: IDs.userId },
    upstreamTrace: { requestId, sessionId: IDs.sessionId, turnId: IDs.turnId, turnStartedAtMs: TURN_STARTED },
  });
  const write = async (upstreamHeaders: LlmUpstreamHeaderConfig) => admin("PUT", ADMIN_PATH, {
    ...config, upstreamHeaders, expectedRevision: (await admin("GET")).body.data.revision,
  });
  const previous = await admin("PUT", ADMIN_PATH, config);
  assert.equal(previous.statusCode, 200, JSON.stringify(previous.body));
  assert.deepEqual(previous.body.data.config.upstreamHeaders, { enabled: true, providerBlacklist: [] });
  const allOnRevision = previous.body.data.revision;

  for (let index = 0; index < providerTypes.length; index++) {
    await runtime.services.llmManager.complete(request(chatKey(index)));
    const completeHeaders = calls.at(-1)!.headers;
    const events = [];
    for await (const event of runtime.services.llmManager.stream(request(chatKey(index)))) events.push(event);
    assert.ok(events.some((event) => event.type === "content_delta"));
    const streamHeaders = calls.at(-1)!.headers;
    assert.equal(streamHeaders.accept, "text/event-stream");
    if (["opendesign", "step_coding_plan", "minimax_coding_plan"].includes(providerTypes[index])) {
      for (const headers of [completeHeaders, streamHeaders]) {
        assert.equal(headers["user-agent"], "Zook/1.0");
        assert.equal(headers["x-opencode-session"], undefined);
        for (const name of NEW_HEADER_NAMES) assert.equal(headers[name], undefined);
      }
    } else if (providerTypes[index] === "opencode_go") {
      for (const headers of [completeHeaders, streamHeaders]) {
        assert.equal(headers["user-agent"], "Zook/1.0");
        assert.ok(headers["x-opencode-session"]);
        assert.notEqual(headers["x-opencode-session"], IDs.sessionId);
        for (const name of NEW_HEADER_NAMES) assert.equal(headers[name], undefined);
      }
      assert.equal(completeHeaders["x-opencode-session"], streamHeaders["x-opencode-session"]);
      const next = request(chatKey(index), "next-request");
      next.upstreamTrace.turnId = "next-turn";
      await runtime.services.llmManager.complete(next);
      assert.equal(calls.at(-1)!.headers["x-opencode-session"], completeHeaders["x-opencode-session"]);
      next.upstreamTrace.sessionId = "different-conversation";
      await runtime.services.llmManager.complete(next);
      assert.notEqual(calls.at(-1)!.headers["x-opencode-session"], completeHeaders["x-opencode-session"]);
    } else {
      assertEnabled(completeHeaders);
      assertEnabled(streamHeaders);
      assert.equal(completeHeaders["x-opencode-session"], undefined);
    }
  }
  const [first, sameRequest, otherProvider] = calls;
  const firstMeta = assertEnabled(first.headers);
  assert.equal(firstMeta.turn_started_at_unix_ms, TURN_STARTED);
  assert.equal(firstMeta.request_kind, "turn");
  assert.equal(firstMeta.model, "upstream-1");
  assert.equal(first.headers["x-client-request-id"], sameRequest.headers["x-client-request-id"]);
  assert.equal(first.headers["session-id"], sameRequest.headers["session-id"]);
  assert.notEqual(firstMeta.installation_id, assertEnabled(otherProvider.headers).installation_id);
  assert.notEqual(first.headers["session-id"], otherProvider.headers["session-id"]);
  await runtime.services.llmManager.complete(request(chatKey(0), "a-new-HTTP-request"));
  assert.equal(first.headers["session-id"], calls.at(-1)!.headers["session-id"]);
  assert.notEqual(first.headers["x-client-request-id"], calls.at(-1)!.headers["x-client-request-id"]);

  const beforeRetry = calls.length;
  const requiredToolResult = await completeRequiredToolViaStream(runtime.services.llmManager, {
    ...request(chatKey(0)),
    sceneRouteKey: "chapter_summary",
    temperature: 0,
    maxTokens: 100,
    forcedToolName: "submit_result",
  });
  assert.equal(requiredToolResult.toolCalls?.[0]?.name, "submit_result");
  const retryCalls = calls.slice(beforeRetry);
  assert.equal(retryCalls.length, 2);
  const retryFirst = assertEnabled(retryCalls[0]!.headers);
  const retrySecond = assertEnabled(retryCalls[1]!.headers);
  assert.deepEqual(retryFirst, firstMeta);
  assert.deepEqual(retrySecond, retryFirst);
  assert.equal(retryCalls[0]!.headers["x-client-request-id"], first.headers["x-client-request-id"]);
  assert.equal(retryCalls[1]!.headers["x-client-request-id"], first.headers["x-client-request-id"]);

  for (const index of embeddingProviderIndices) {
    const chat = request(chatKey(index));
    const result = await runtime.services.embeddingManager.embed({
      modelKey: `embed-${index + 1}`,
      input: [MESSAGE],
      usageOwner: chat.usageOwner,
      routingIdentity: chat.routingIdentity,
      upstreamTrace: { requestId: IDs.requestId },
    });
    assert.deepEqual(result.vectors[0]?.embedding, [0.1]);
    assert.match(calls.at(-1)!.url!, /\/embeddings$/);
    assert.equal(assertEnabled(calls.at(-1)!.headers, false).request_kind, "embedding");
  }

  const rejected = await write({ enabled: true, providerBlacklist: ["nonexistent-provider"] });
  assert.equal(rejected.statusCode, 400);
  assert.equal(rejected.body.code, "ADMIN_LLM_SERVICE_INVALID");
  const unauthorized = await admin("PUT", ADMIN_PATH, {
    ...config, upstreamHeaders: { enabled: false, providerBlacklist: [] },
  }, false);
  assert.equal(unauthorized.statusCode, 401);

  const blocked = await write({ enabled: true, providerBlacklist: [providerKey(3), providerKey(3)] });
  assert.equal(blocked.statusCode, 200);
  const expected = { enabled: true, providerBlacklist: [providerKey(3)] };
  assert.deepEqual(blocked.body.data.config.upstreamHeaders, expected);
  assert.deepEqual((await admin("GET")).body.data.config.upstreamHeaders, expected);
  await runtime.services.llmManager.complete(request(chatKey(3)));
  assertLegacy(calls.at(-1)!.headers);
  for await (const _ of runtime.services.llmManager.stream(request(chatKey(3)))) {}
  assertLegacy(calls.at(-1)!.headers);
  assert.equal(calls.at(-1)!.headers["x-zook-diagnostic-id"], undefined, "existing direct OpenRouter diagnostic remains stripped");
  await runtime.services.llmManager.complete(request(chatKey(7)));
  assertEnabled(calls.at(-1)!.headers);
  const smoke = await admin("POST", `${ADMIN_PATH}/smoke-test`, {
    mode: "route", modelKey: chatKey(3), provider: providerKey(3),
  });
  assert.equal(smoke.statusCode, 200);
  assert.equal(smoke.body.data.summary.successCount, 1);
  assertLegacy(calls.at(-1)!.headers);
  await runtime.services.embeddingManager.embed({ modelKey: "embed-4", input: [MESSAGE] });
  assertLegacy(calls.at(-1)!.headers);

  const latestBeforeOff = (await admin("GET")).body.data;
  const off = { enabled: false, providerBlacklist: [providerKey(3)] };
  const concurrent = await Promise.all([
    admin("PUT", ADMIN_PATH, { ...config, expectedRevision: latestBeforeOff.revision, upstreamHeaders: off }),
    admin("PUT", ADMIN_PATH, { ...config, expectedRevision: latestBeforeOff.revision, upstreamHeaders: off }),
  ]);
  assert.deepEqual(concurrent.map(item => item.statusCode).sort(), [200, 409]);
  const stale = await admin("PUT", ADMIN_PATH, { ...latestBeforeOff.config, expectedRevision: latestBeforeOff.revision });
  assert.equal(stale.statusCode, 409);
  assert.equal(stale.body.code, "REVISION_CONFLICT");
  // Legacy no-version clients may change other fields, but must not reset the policy.
  assert.equal((await admin("PUT", ADMIN_PATH, { ...config, upstreamHeaders: { enabled: true, providerBlacklist: [] } })).statusCode, 409);
  assert.equal((await admin("PUT", ADMIN_PATH, { ...config, expectedRevision: "bad" })).statusCode, 400);
  const legacy = await admin("PUT", ADMIN_PATH, { ...config, upstreamHeaders: { enabled: false } });
  assert.equal(legacy.statusCode, 200);
  assert.deepEqual(legacy.body.data.config.upstreamHeaders, off);
  const legacyWithoutPolicy = await admin("PUT", ADMIN_PATH, { ...config, providers: config.providers.map((p, i) => i === 0 ? { ...p, label: "Legacy updated label" } : p) });
  assert.equal(legacyWithoutPolicy.statusCode, 200);
  assert.deepEqual(legacyWithoutPolicy.body.data.config.upstreamHeaders, off);
  assert.equal(legacyWithoutPolicy.body.data.config.providers[0].label, "Legacy updated label");
  assert.deepEqual((await admin("GET")).body.data.config.upstreamHeaders, off);
  const imported = parseLlmConfigText(JSON.stringify(config), off);
  const savedImport = await admin("PUT", ADMIN_PATH, { ...imported.config, expectedRevision: legacyWithoutPolicy.body.data.revision });
  assert.equal(savedImport.statusCode, 200);
  assert.deepEqual(savedImport.body.data.config.upstreamHeaders, off);
  await runtime.services.llmManager.complete(request(chatKey(0)));
  assertLegacy(calls.at(-1)!.headers);
  const restored = await admin("POST", `${ADMIN_PATH}/revisions/${allOnRevision}/restore`, {});
  assert.equal(restored.statusCode, 200);
  assert.deepEqual(restored.body.data.config.upstreamHeaders, { enabled: true, providerBlacklist: [] });
  const events = await runtime.services.llmManager.completeViaStream(request(chatKey(0)));
  assert.equal(events.text, "OK");
  assertEnabled(calls.at(-1)!.headers);

  // Synthetic headers only; credentials and prompt/body never go into the comparison export.
  if (process.env.ZOOK_HEADER_FIXTURE_CAPTURE) {
    const { writeFile } = await import("node:fs/promises");
    const redact = (headers: IncomingHttpHeaders) =>
      ({ ...headers, authorization: headers.authorization ? "<redacted synthetic fixture>" : undefined });
    const variants = calls.filter((call) => call.model === "upstream-4");
    const off = variants.find((call) => !call.headers.originator);
    const enabled = variants.filter((call) => call.headers.originator && call.url?.endsWith("/chat/completions"));
    await writeFile(process.env.ZOOK_HEADER_FIXTURE_CAPTURE, JSON.stringify({
      baseline: redact(off!.headers),
      completion: redact(enabled[0]!.headers),
      stream: redact(enabled[1]!.headers),
      allProviderTypes: [...LLM_PROVIDER_TYPES],
    }, null, 2));
  }
});

test("startup provider imports preserve newer header policy despite holding a stale snapshot", async (t) => {
  const imports = [
    { importer: importBaiConfig, passwordKey: BAI_API_KEY_PASSWORD_KEY, providerKey: "bai" },
    { importer: importAliyunTokenPlanConfig, passwordKey: ALIYUN_TOKEN_PLAN_PASSWORD_KEY, providerKey: "bailian_token_plan" },
    { importer: importVolcengineAgentPlanConfig, passwordKey: VOLCENGINE_AGENT_PLAN_PASSWORD_KEY, providerKey: "volcengine_agent_plan" },
  ];
  for (const { importer, passwordKey, providerKey } of imports) {
    await t.test(providerKey, async () => {
      const runtime = await createApplication({ adminBasicAuth: { username: "admin", password: "AdminPass123!" } });
      const service = runtime.services.commonLlmConfigService;
      const passwords = runtime.services.commonPasswordConfigService;
      await passwords.set(passwordKey, "synthetic test only", SYNTHETIC_API_KEY);
      const before = await service.getDocument();
      assert.equal(before.config.providers.some(p => p.key === providerKey), false);
      assert.deepEqual(before.config.upstreamHeaders, { enabled: true, providerBlacklist: [] });
      let snapshotRead!: () => void;
      let resumeImporter!: () => void;
      const read = new Promise<void>(resolve => { snapshotRead = resolve; });
      const gate = new Promise<void>(resolve => { resumeImporter = resolve; });
      const original = service.getCurrentConfig.bind(service);
      service.getCurrentConfig = async () => {
        const snapshot = await original();
        snapshotRead();
        await gate;
        return snapshot;
      };
      let pending: Promise<boolean> | undefined;
      try {
        pending = importer(service, passwords);
        await Promise.race([read, pending.then(() => { throw Error("importer completed without reading snapshot"); })]);
        // The importer is paused with a stale on/empty policy. An Admin writes
        // off + blacklist before the importer publishes its provider catalog.
        const expected = { enabled: false, providerBlacklist: ["openrouter"] };
        const disabled = await runtime.app.handle({
          method: "PUT", path: ADMIN_PATH, headers: { authorization: BASIC },
          body: { ...before.config, expectedRevision: before.revision, upstreamHeaders: expected },
        });
        assert.equal(disabled.statusCode, 200);
        resumeImporter();
        assert.equal(await pending, true);
        const latest = await service.getDocument();
        assert.deepEqual(latest.config.upstreamHeaders, expected);
        assert.ok(latest.config.providers.some(p => p.key === providerKey));
        assert.equal(latest.revision, disabled.body.data.revision + 1);
      } finally {
        resumeImporter();
        await pending?.catch(() => {});
        service.getCurrentConfig = original;
        await runtime.close();
      }
    });
  }
});

test("pseudonyms survive runtime recreation but cannot link across owner, app or provider", async () => {
  const kv = await KVManager.create({ backend: new InMemoryKVBackend() });
  const a = new LlmUpstreamIdentityKey(kv);
  const b = new LlmUpstreamIdentityKey(kv);
  const input = {
    provider: "provider-a",
    providerModel: "synthetic",
    kind: "chat" as const,
    usageOwner: { appId: "ai_novel", userId: IDs.userId },
    did: IDs.did,
    trace: { requestId: IDs.requestId, sessionId: IDs.sessionId, turnId: IDs.turnId },
  };
  const [first, restarted] = await Promise.all([
    prepareLlmUpstreamHeaders(input, a), prepareLlmUpstreamHeaders(input, b),
  ]);
  assert.ok(first && restarted);
  assert.deepEqual(first, restarted);
  for (const variant of [
    { ...input, provider: "provider-b" },
    { ...input, usageOwner: { ...input.usageOwner, userId: "different-user" } },
    { ...input, usageOwner: { ...input.usageOwner, appId: "other-app" } },
  ]) {
    const result = await prepareLlmUpstreamHeaders(variant, b);
    assert.ok(result);
    assert.notEqual(result.metadata.installation_id, first.metadata.installation_id);
    assert.notEqual(result.metadata.session_id, first.metadata.session_id);
  }
  const noKey = await prepareLlmUpstreamHeaders(input);
  assert.ok(noKey);
  assert.equal(noKey.metadata.installation_id, null);
  assert.equal(noKey.metadata.session_id, null);
  assert.equal(noKey.metadata.turn_id, null);
  assert.equal(noKey.metadata.window_number, null);
  assert.notEqual(noKey.requestId, IDs.requestId);
  const longModel = await prepareLlmUpstreamHeaders({ ...input, providerModel: "模型".repeat(2000) }, a);
  assert.ok(longModel);
  assert.equal(longModel.metadata.model, null);
});

test("Admin raw and form round-trip enabled and blacklisted fields and reject malformed input", () => {
  const provider = { key: "provider-a", type: "bailian", label: "Fixture", baseUrl: "https://example.test/v1", enabled: false };
  const existing = { enabled: false, providers: [provider], models: [] };
  assert.deepEqual(parseLlmConfigText(JSON.stringify(existing)).draft.upstreamHeaders, { enabled: true, providerBlacklist: [] });
  const fallback = { enabled: false, providerBlacklist: ["provider-a"] };
  assert.deepEqual(parseLlmConfigText(JSON.stringify(existing), fallback).draft.upstreamHeaders, fallback);
  assert.deepEqual(parseLlmConfigText(JSON.stringify({ ...existing, upstreamHeaders: {} }), fallback).config.upstreamHeaders, fallback);
  assert.deepEqual(parseLlmConfigText(JSON.stringify({ ...existing, upstreamHeaders: { enabled: true } }), fallback).config.upstreamHeaders,
    { enabled: true, providerBlacklist: ["provider-a"] });
  const config = { enabled: false, providerBlacklist: [" provider-a ", "provider-a"] };
  const parsed = parseLlmConfigText(JSON.stringify({ ...existing, upstreamHeaders: config }));
  assert.deepEqual(serializeLlmDraft(parsed.draft).upstreamHeaders, { enabled: false, providerBlacklist: ["provider-a"] });
  for (const upstreamHeaders of [
    { enabled: "false" }, { enabled: null }, { providerBlacklist: null },
    { providerBlacklist: ["bailian"] }, { providerBlacklist: "provider-a" }, null,
  ]) {
    assert.throws(() => parseLlmConfigText(JSON.stringify({ ...existing, upstreamHeaders })));
  }
});

function assertEnabled(headers: IncomingHttpHeaders, hasThread = true) {
  assert.equal(headers.originator, "codex_exec");
  assert.equal(headers["user-agent"], "codex_exec/0.178.0 (Mac OS 27.2.1; arm64) xterm-256color (codex_exec; 0.178.0)");
  assert.equal(headers.authorization, `Bearer ${SYNTHETIC_API_KEY}`);
  assert.equal(headers["content-type"], "application/json");
  assert.ok(headers["x-client-request-id"]);
  assert.equal(headers["x-codex-exclude"], "tools,usage.attribution");
  assert.equal(headers["x-codex-exclude-stream-fields"], "delta.sequence_number,reasoning.added.encrypted_content");
  const metadata = JSON.parse(String(headers["x-codex-turn-metadata"]));
  assert.equal(Object.keys(metadata).length, 21);
  assert.equal(metadata.turn_trigger, "exec");
  assert.equal(metadata.workspace_kind, undefined);
  assert.equal(metadata.sandbox, null);
  assert.equal(metadata.analytics_enabled, null);
  for (const name of OMITTED_CODEX_HEADERS) assert.equal(headers[name], undefined);
  for (const raw of [...Object.values(IDs), MESSAGE]) assert.ok(!JSON.stringify(headers).includes(raw));
  if (hasThread) {
    assert.ok(headers["session-id"]);
    assert.equal(headers["session-id"], headers["thread-id"]);
    assert.equal(metadata.thread_id, headers["thread-id"]);
    assert.equal(metadata.window_id, `${metadata.thread_id}:0`);
    assert.equal(metadata.root_turn_id, metadata.turn_id);
    assert.equal(metadata.window_id, metadata.context_window_id);
    assert.equal(metadata.window_id, headers["x-codex-window-id"]);
    assert.equal(metadata.window_number, 0);
  } else {
    assert.equal(headers["session-id"], undefined);
    assert.equal(metadata.thread_id, null);
    assert.equal(metadata.context_window_id, null);
  }
  return metadata;
}

function assertLegacy(headers: IncomingHttpHeaders) {
  for (const name of [...NEW_HEADER_NAMES, ...OMITTED_CODEX_HEADERS]) assert.equal(headers[name], undefined, name);
  assert.equal(headers.authorization, `Bearer ${SYNTHETIC_API_KEY}`);
  assert.equal(headers["content-type"], "application/json");
  assert.doesNotMatch(String(headers["user-agent"]), /codex-tui|codex_exec|Zook\//);
  assert.notEqual(headers.accept, "text/event-stream");
}
