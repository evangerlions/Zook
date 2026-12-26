import assert from "node:assert/strict";
import test from "node:test";
import { resolveRuntimeLlmProviderKeys } from "../../src/application-llm-provider-keys.ts";
import { prepareLlmUpstreamHeaders } from "../../src/services/llm-upstream-headers.ts";
import { OpenCodeGoProvider } from "../../src/services/opencode-go-provider.ts";
import type { ResolvedLLMCompletionRequest } from "../../src/services/llm-manager.ts";
import { createDefaultLlmConfig, createEmptyLlmProvider, serializeLlmDraft } from "../../apps/admin-web/app/lib/llm-config.ts";

const baseUrl = "https://opencode.ai/inference/go/openai/v1";
const request: ResolvedLLMCompletionRequest = {
  model: {
    provider: "go-primary", adapterType: "opencode_go",
    modelKey: "deepseek-v4-flash", resolvedModelKey: "deepseek-v4-flash",
    providerModel: "deepseek-v4.1-flash",
  },
  messages: [{ role: "user", content: "Hello" }],
  maxTokens: 4096,
  providerOptions: { enable_thinking: true },
};

test("Admin accepts a named Go instance and runtime validates both route kinds", () => {
  const draft = createDefaultLlmConfig();
  draft.providers = [{ ...createEmptyLlmProvider(), key: "go-primary", type: "opencode_go",
    label: "OpenCode Go", baseUrl, apiKey: "{{zook.ps.opencode_go.api_key}}" }];
  assert.equal(serializeLlmDraft(draft).providers[0].type, "opencode_go");
  const keys = resolveRuntimeLlmProviderKeys({});
  assert.ok(keys.chat.has("opencode_go"));
  assert.ok(keys.embedding.has("opencode_go"));
});

test("Go uses the route credential, preserves model identity and returns reasoning", async () => {
  const provider = new OpenCodeGoProvider({ fetchImplementation: async (input, init) => {
    assert.equal(String(input), baseUrl + "/chat/completions");
    assert.equal(new Headers(init?.headers).get("authorization"), "Bearer test-go");
    const body = JSON.parse(String(init?.body));
    assert.equal(body.model, "deepseek-v4.1-flash");
    assert.equal(body.max_tokens, 4096);
    assert.equal(body.reasoning_effort, "low");
    assert.equal(body.enable_thinking, undefined);
    return Response.json({ choices: [{ message: { content: "OK", reasoning_content: "checked" } }] });
  } });
  const result = await provider.complete({ ...request, model: { ...request.model,
    providerConfig: { baseUrl, apiKey: "test-go", timeoutMs: 30000 } } });
  assert.equal(result.provider, "go-primary");
  assert.equal(result.modelKey, "deepseek-v4-flash");
  assert.equal(result.reasoningText, "checked");
  assert.equal(result.text, "OK");
});

test("Go stream sends tools, collects usage and ends on DONE", async () => {
  const tools = [{ type: "function", function: { name: "save", parameters: { type: "object" } } }];
  const provider = new OpenCodeGoProvider({ apiKey: "test", fetchImplementation: async (input, init) => {
    assert.equal(String(input), baseUrl + "/chat/completions");
    const body = JSON.parse(String(init?.body));
    assert.equal(body.stream, true);
    assert.equal(body.stream_options.include_usage, true);
    assert.equal(body.reasoning_effort, "low");
    assert.deepEqual(body.tools, tools);
    const chunks = [
      { choices: [{ delta: { reasoning_content: "checking" } }] },
      { choices: [{ delta: { content: "OK" }, finish_reason: "stop" }] },
      { choices: [], usage: { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 } },
    ];
    return new Response(chunks.map(c => "data: " + JSON.stringify(c) + "\n\n").join("") + "data: [DONE]\n\n",
      { headers: { "Content-Type": "text/event-stream" } });
  } });
  const events = [];
  for await (const event of provider.stream({ ...request, providerOptions: { tools, enable_thinking: true } })) {
    events.push(event.type);
  }
  assert.deepEqual(events, ["reasoning_delta", "content_delta", "usage", "done"]);
});

test("Go selects supported effort only and respects explicit options", async () => {
  const provider = new OpenCodeGoProvider({ apiKey: "test", fetchImplementation: async (_, init) => {
    const body = JSON.parse(String(init?.body));
    return Response.json({ choices: [{ message: { content: String(body.reasoning_effort ?? body.thinking_budget) } }] });
  } });
  for (const [providerModel, options, expected] of [
    ["deepseek-v4-pro", {}, "high"], ["kimi-k3", {}, "max"], ["qwen3.7-plus", {}, "512"],
    ["glm-5.3", { reasoning_effort: "max" }, "max"], ["qwen3.7-plus", { thinking_budget: 1024 }, "1024"],
    ["deepseek-v4-pro", { enable_thinking: false }, "undefined"],
    ["hy4", { enable_thinking: false }, "none"], ["unlisted", {}, "undefined"],
  ] as const) {
    const result = await provider.complete({ ...request, model: { ...request.model, providerModel }, providerOptions: options });
    assert.equal(result.text, expected, providerModel);
  }
});

test("Go embeds through the subscription endpoint", async () => {
  const provider = new OpenCodeGoProvider({ apiKey: "test", fetchImplementation: async (input, init) => {
    assert.equal(String(input), baseUrl + "/embeddings");
    assert.equal(new Headers(init?.headers).has("x-opencode-session"), false);
    assert.deepEqual(JSON.parse(String(init?.body)), { model: "qwen3-embedding-8b", input: ["Hello"] });
    return Response.json({ data: [{ index: 0, embedding: [0.5] }] });
  } });
  const result = await provider.embed({ model: { ...request.model, providerModel: "qwen3-embedding-8b" }, input: ["Hello"] });
  assert.deepEqual(result.vectors, [{ index: 0, embedding: [0.5] }]);
});

test("Go reports upstream errors without exposing suppressed provider text", async () => {
  const provider = new OpenCodeGoProvider({ apiKey: "test", fetchImplementation: async () =>
    Response.json({ error: { message: "sensitive text" } }, { status: 429 }) });
  await assert.rejects(provider.complete({ ...request, providerOptions: { zookLogBodyMode: "suppress" } }), {
    code: "LLM_PROVIDER_REQUEST_FAILED",
    message: "Upstream model request failed.",
    details: { provider: "opencode_go", statusCode: 429 },
  });
});

test("Go gives each smoke test, recovery probe and untracked call its own session", async () => {
  const sessions = new Set<string>();
  const provider = new OpenCodeGoProvider({ apiKey: "test", fetchImplementation: async (_, init) => {
    const headers = new Headers(init?.headers);
    assert.equal(headers.get("user-agent"), "Zook/1.0");
    const session = headers.get("x-opencode-session");
    assert.ok(session);
    sessions.add(session);
    return Response.json({ choices: [{ message: { content: "OK" } }] });
  } });
  for (const kind of ["smoke_test", "smoke_test", "route_probe", "route_probe", "chat"] as const) {
    const upstreamHeaders = await prepareLlmUpstreamHeaders({
      provider: request.model.provider, providerModel: request.model.providerModel, kind,
    });
    await provider.complete({ ...request, model: { ...request.model, upstreamHeaders } });
  }
  await provider.complete({ ...request, model: { ...request.model, upstreamHeaders: false } });
  assert.equal(sessions.size, 6);
});
