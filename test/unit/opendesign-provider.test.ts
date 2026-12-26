import assert from "node:assert/strict";
import test from "node:test";
import { createDefaultLlmConfig, createEmptyLlmProvider, serializeLlmDraft } from "../../apps/admin-web/app/lib/llm-config.ts";
import { resolveRuntimeLlmProviderKeys } from "../../src/application-llm-provider-keys.ts";
import type { ResolvedLLMCompletionRequest } from "../../src/services/llm-manager-types.ts";
import { OpenDesignProvider } from "../../src/services/opendesign-provider.ts";

const endpoint = "https://amr-link.open-design.ai/v1";
const model = {
  provider: "design-primary", adapterType: "opendesign", providerModel: "deepseek-v4.1-flash-eco-1214",
  modelKey: "deepseek-v4-flash", resolvedModelKey: "deepseek-v4-flash",
};
const request: ResolvedLLMCompletionRequest = {
  model, messages: [{ role: "user", content: "OK" }], maxTokens: 512,
};

test("OpenDesign is a named chat provider with a secret reference in Admin", () => {
  const draft = createDefaultLlmConfig();
  draft.providers = [{ ...createEmptyLlmProvider(), type: "opendesign", key: model.provider,
    label: "OpenDesign", baseUrl: endpoint, apiKey: "{{zook.ps.opendesign.api_key}}" }];
  assert.equal(serializeLlmDraft(draft).providers[0].type, "opendesign");
  const keys = resolveRuntimeLlmProviderKeys({});
  assert.ok(keys.chat.has("opendesign"));
  assert.ok(!keys.embedding.has("opendesign"));
});

test("Flash Eco uses the selected key, preserves the logical model and respects explicit reasoning choices", async () => {
  const bodies: Record<string, unknown>[] = [];
  const provider = new OpenDesignProvider({ fetchImplementation: async (url, init) => {
    assert.equal(String(url), endpoint + "/chat/completions");
    assert.equal(new Headers(init?.headers).get("authorization"), "Bearer test-design");
    const body = JSON.parse(String(init?.body));
    assert.equal(body.enable_thinking, undefined);
    assert.equal(body.model, model.providerModel);
    bodies.push(body);
    return Response.json({ choices: [{ message: { content: "OK" }, finish_reason: "stop" }] });
  } });
  for (const options of [{ enable_thinking: true }, { reasoning_effort: "high" }, { enable_thinking: false }]) {
    const result = await provider.complete({ ...request, providerOptions: options, model: {
      ...model, providerConfig: { baseUrl: endpoint, apiKey: "test-design", timeoutMs: 60000 },
    } });
    assert.equal(result.provider, model.provider);
    assert.equal(result.modelKey, model.modelKey);
    assert.equal(result.text, "OK");
  }
  assert.deepEqual(bodies.map(b => b.reasoning_effort), ["low", "high", undefined]);
  assert.deepEqual(bodies[2].thinking, { type: "disabled" });
});

test("OpenDesign preserves streamed tool calls and token usage", async () => {
  const tools = [{ type: "function", function: { name: "save", parameters: { type: "object" } } }];
  const provider = new OpenDesignProvider({ apiKey: "test", fetchImplementation: async (url, init) => {
    assert.equal(String(url), endpoint + "/chat/completions");
    const body = JSON.parse(String(init?.body));
    assert.equal(body.stream_options.include_usage, true);
    assert.deepEqual(body.tools, tools);
    assert.equal(body.reasoning_effort, "low");
    const events = [
      { choices: [{ delta: { tool_calls: [{ index: 0, id: "t1", type: "function", function: { name: "save", arguments: "{}" } }] } }] },
      { choices: [{ delta: {}, finish_reason: "tool_calls" }] },
      { choices: [], usage: { prompt_tokens: 6, completion_tokens: 5, total_tokens: 11 } },
    ];
    return new Response(events.map(e => "data: " + JSON.stringify(e) + "\n\n").join("") + "data: [DONE]\n\n",
      { headers: { "Content-Type": "text/event-stream" } });
  } });
  const events = [];
  for await (const event of provider.stream({ ...request, providerOptions: { tools } })) events.push(event);
  assert.equal(events.find(e => e.type === "tool_call")?.toolCall.name, "save");
  assert.equal(events.find(e => e.type === "usage")?.usage.totalTokens, 11);
  assert.equal(events.at(-1)?.type, "done");
});
