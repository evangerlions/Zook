import assert from "node:assert/strict";
import test from "node:test";
import { createDefaultLlmConfig, createEmptyLlmProvider, serializeLlmDraft } from "../../apps/admin-web/app/lib/llm-config.ts";
import { resolveRuntimeLlmProviderKeys } from "../../src/application-llm-provider-keys.ts";
import type { ResolvedLLMCompletionRequest } from "../../src/services/llm-manager-types.ts";
import { MiniMaxCodingPlanProvider } from "../../src/services/minimax-coding-plan-provider.ts";

const baseUrl = "https://api.minimax.cn/v1";
const model = {
  provider: "mini-primary", adapterType: "minimax_coding_plan", providerModel: "DeepSeek-Flash",
  modelKey: "deepseek-v4-flash", resolvedModelKey: "deepseek-v4-flash",
};
const request: ResolvedLLMCompletionRequest = {
  model, messages: [{ role: "user", content: "OK" }], maxTokens: 512,
};

test("MiniMax uses existing chat models and PASSWORDS without adding an embedding provider", () => {
  const draft = createDefaultLlmConfig();
  draft.providers = [{ ...createEmptyLlmProvider(), type: model.adapterType, key: model.provider,
    label: "MiniMax Coding Plan", baseUrl, apiKey: "{{zook.ps.minimax_coding_plan.api_key}}" }];
  const saved = serializeLlmDraft(draft).providers[0];
  assert.equal(saved.type, model.adapterType);
  assert.equal(saved.apiKey, draft.providers[0].apiKey);
  const keys = resolveRuntimeLlmProviderKeys({});
  assert.ok(keys.chat.has(model.adapterType));
  assert.ok(!keys.embedding.has(model.adapterType));
});

test("MiniMax uses subscription URL and route credentials, enforces low Flash effort and honors disabled thinking", async () => {
  const provider = new MiniMaxCodingPlanProvider({ apiKey: "not-used", fetchImplementation: async (url, init) => {
    assert.equal(String(url), baseUrl + "/chat/completions");
    assert.equal(new Headers(init?.headers).get("authorization"), "Bearer route-test");
    const body = JSON.parse(String(init?.body));
    assert.equal(body.max_completion_tokens, 512);
    assert.equal(body.max_tokens, undefined);
    assert.equal(body.temperature, body.reasoning_effort === "none" ? 0.8 : undefined);
    for (const key of ["enable_thinking", "reasoning", "thinking", "thinking_budget"]) assert.ok(!(key in body));
    return Response.json({ choices: [{ message: {
      content: body.model, reasoning: body.reasoning_effort,
    }, finish_reason: "stop" }] });
  } });
  const cases: [string, Record<string, unknown>, string | undefined][] = [
    ...["MiniMax-M4", "MiniMax-M3.1-Flash", model.providerModel]
      .map((name): [string, Record<string, unknown>, string] => [name, {}, "low"]),
    [model.providerModel, { enable_thinking: false }, "none"],
    [model.providerModel, { thinking: { type: "disabled" } }, "none"],
    ["MiniMax-M4", { enable_thinking: false }, "low"],
    [model.providerModel, { reasoning: { effort: "high" } }, "low"],
    [model.providerModel, { reasoning_effort: "max" }, "low"],
    ["MiniMax-M4", { reasoning_effort: "high" }, "high"],
    ["future-model", {}, undefined],
  ];
  for (const [providerModel, providerOptions, effort] of cases) {
    const result = await provider.complete({ ...request, temperature: 0.8, providerOptions, model: {
      ...model, providerModel, providerConfig: { baseUrl, apiKey: "route-test", timeoutMs: 30000 },
    } });
    assert.equal(result.provider, model.provider);
    assert.equal(result.modelKey, model.modelKey);
    assert.equal(result.text, providerModel);
    assert.equal(result.reasoningText, effort);
  }
});

test("MiniMax keeps tool IDs and thinking on the next tool round, separate from visible output", async () => {
  const provider = new MiniMaxCodingPlanProvider({ apiKey: "fixture", fetchImplementation: async (_, init) => {
    const body = JSON.parse(String(init?.body));
    assert.equal(body.messages[0].reasoning_content, "fixture");
    assert.equal(body.messages[0].tool_calls[0].id, "t1");
    assert.equal(body.messages[1].tool_call_id, "t1");
    assert.equal(body.stream_options.include_usage, true);
    const events = [
      { choices: [{ delta: { reasoning_content: "draft" } }] },
      { choices: [{ delta: { content: "ready" }, finish_reason: "stop" }] },
      { choices: [], usage: { prompt_tokens: 6, completion_tokens: 5, total_tokens: 11 } },
    ];
    return new Response(events.map(e => "data: " + JSON.stringify(e) + "\n\n").join("") + "data: [DONE]\n\n",
      { headers: { "Content-Type": "text/event-stream" } });
  } });
  const events = await Array.fromAsync(provider.stream({ ...request, messages: [
    { role: "assistant", reasoningContent: "fixture", content: "", toolCalls: [{ id: "t1", name: "save", input: {} }] },
    { role: "tool", toolCallId: "t1", content: "OK" },
  ] }));
  assert.deepEqual(events.map(e => e.type), ["reasoning_delta", "content_delta", "usage", "done"]);
  assert.equal(events.find(e => e.type === "content_delta")?.text, "ready");
});
