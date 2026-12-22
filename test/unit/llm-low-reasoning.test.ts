import assert from "node:assert/strict";
import test from "node:test";
import { resolveLowReasoningOptions } from "../../src/services/llm-low-reasoning.ts";
import { BailianOpenAICompatibleProvider } from "../../src/services/bailian-openai-compatible-provider.ts";
import { AliyunTokenPlanProvider } from "../../src/services/aliyun-token-plan-provider.ts";
import { VolcengineProvider } from "../../src/services/volcengine-provider.ts";
import { VolcengineAgentPlanProvider } from "../../src/services/volcengine-agent-plan-provider.ts";
import { BaiOpenAICompatibleProvider } from "../../src/services/bai-openai-compatible-provider.ts";
import { OpenRouterOpenAICompatibleProvider } from "../../src/services/openrouter-openai-compatible-provider.ts";

for (const [adapterType, providerModel, resolvedModelKey] of [
  ["volcengine", "ep-test", "doubao-seed-2.1-pro"],
  ["volcengine", "ep-lite", "doubao-seed-2.1-lite"],
  ["volcengine_agent_plan", "doubao-seed-evolving", "seed"],
  ["volcengine_agent_plan", "deepseek-v4.1-flash-economy", "flash"],
  ["bai", "glm-5.3-flash", "glm"],
  ["bailian", "qwen3.6-flash", "flash"],
  ["bailian_token_plan", "deepseek-v4-flash-0731", "flash"],
  ["openrouter", "deepseek/deepseek-v4.1-flash-1017", "flash"],
] as const) {
  test(`${adapterType}/${providerModel} defaults to low on the selected route`, () => {
    const model = { provider: "backup", adapterType, modelKey: "requested", resolvedModelKey, providerModel };
    const resolve = (providerOptions?: Record<string, unknown>) =>
      resolveLowReasoningOptions({ model, messages: [], providerOptions });
    const expected = adapterType === "openrouter"
      ? { reasoning: { enabled: true, effort: "low" } } : { reasoning_effort: "low" };
    assert.deepEqual(resolve(), expected);
    assert.deepEqual(resolve({ enable_thinking: true }), adapterType === "openrouter"
      ? expected : { enable_thinking: true, ...expected });
    for (const options of [
      { enable_thinking: false }, { thinking: { type: "disabled" } },
      { reasoning: { enabled: false } }, { reasoning_effort: "high" },
      { reasoning: { effort: "medium" } }, { thinking_budget: 512 },
      { reasoning: { max_tokens: 512 } },
    ]) assert.deepEqual(resolve(options), options);
  });
}

test("unknown endpoints and unsupported releases do not inherit the requested model's effort", () => {
  for (const providerModel of ["ep-other", "unknown-v1"]) {
    const model = { provider: "volcengine", providerModel,
      modelKey: "doubao-seed-2.1-pro", resolvedModelKey: "other" };
    assert.equal(resolveLowReasoningOptions({ model, messages: [] }), undefined);
  }
});


for (const [provider, providerModel, Adapter] of [
  ["volcengine", "ep-test", VolcengineProvider],
  ["volcengine_agent_plan", "doubao-seed-evolving", VolcengineAgentPlanProvider],
  ["bailian", "qwen3.8-max", BailianOpenAICompatibleProvider],
  ["bailian_token_plan", "deepseek-v4-flash-0731", AliyunTokenPlanProvider],
  ["openrouter", "z-ai/glm-5.3-flash", OpenRouterOpenAICompatibleProvider],
  ["bai", "glm-5.3-flash", BaiOpenAICompatibleProvider],
] as const) {
  test(`${provider} sends low on both chat transports`, async () => {
    const bodies: Record<string, unknown>[] = [];
    const adapter = new Adapter({
      apiKey: "test",
      fetchImplementation: async (_, init) => {
        const body = JSON.parse(String(init?.body));
        bodies.push(body);
        return body.stream
          ? new Response('data: {"choices":[{"delta":{"content":"OK"}}]}\n\ndata: [DONE]\n\n',
            { headers: { "Content-Type": "text/event-stream" } })
          : Response.json({ choices: [{ message: { content: "OK" }, finish_reason: "stop" }] });
      },
    });
    const request = {
      model: { provider, providerModel, modelKey: "auto", resolvedModelKey: "doubao-seed-2.1-pro" },
      messages: [{ role: "user" as const, content: "OK" }],
      providerOptions: { enable_thinking: true },
    };
    await adapter.complete(request);
    for await (const _event of adapter.stream(request)) { /* drain */ }
    assert.equal(bodies.length, 2);
    for (const body of bodies) {
      if (provider === "openrouter") assert.deepEqual(body.reasoning, { enabled: true, effort: "low" });
      else assert.equal(body.reasoning_effort, "low");
    }
    assert.deepEqual(request.providerOptions, { enable_thinking: true });
  });
}

for (const [provider, providerModel, effort] of [
  ["bailian", "glm-5.2", "high"],
  ["bailian_token_plan", "glm-5.2", "high"],
  ["bailian_token_plan", "deepseek-v4-pro", "high"],
  ["bailian_token_plan", "deepseek-v4-pro-0813", "low"],
  ["volcengine_agent_plan", "deepseek-v4-pro", "low"],
  ["volcengine_agent_plan", "deepseek-v4-flash", "low"],
  ["volcengine", "deepseek-v4-flash-260425", "high"],
  ["volcengine", "deepseek-v4-pro-260425", "high"],
  ["volcengine", "glm-5-2-260617", "low"],
  ["bai", "glm-5.2", "high"],
  ["bai", "deepseek-v4-pro", "low"],
  ["bai", "kimi-k3", "max"],
  ["bai", "minimax-m3", undefined],
] as const) {
  test(`${provider}/${providerModel} respects the minimum effort of the selected release`, () => {
    const model = { provider, providerModel, modelKey: "auto", resolvedModelKey: "fallback" };
    const resolve = (providerOptions?: Record<string, unknown>) =>
      resolveLowReasoningOptions({ model, messages: [], providerOptions });
    assert.equal(resolve()?.reasoning_effort, effort);
    assert.deepEqual(resolve({ enable_thinking: false }), { enable_thinking: false });
    assert.deepEqual(resolve({ reasoning_effort: "medium" }), { reasoning_effort: "medium" });
  });
}

test("OpenRouter distinguishes original DeepSeek aliases, newer releases and budget-based models", () => {
  for (const [providerModel, effort] of [
    ["deepseek/deepseek-v4-flash", "high"],
    ["deepseek/deepseek-v4-pro", "high"],
    ["deepseek/deepseek-v4-flash-0731", "low"],
    ["deepseek/deepseek-v4-pro-0813", "low"],
    ["qwen/qwen3.7-flash", "minimal"],
  ] as const) {
    const model = { provider: "openrouter", providerModel, modelKey: "auto", resolvedModelKey: "fallback" };
    assert.deepEqual(resolveLowReasoningOptions({ model, messages: [] }),
      { reasoning: { enabled: true, effort } });
  }
});

for (const [provider, providerModel] of [
  ["bailian", "qwen3.6-plus"],
  ["bailian_token_plan", "qwen3.7-plus"],
  ["bailian_token_plan", "qwen3.7-max"],
] as const) {
  test(`${provider}/${providerModel} limits thinking without limiting the answer`, () => {
    const model = { provider, providerModel, modelKey: "auto", resolvedModelKey: providerModel };
    const resolve = (providerOptions: Record<string, unknown>) =>
      resolveLowReasoningOptions({ model, messages: [], providerOptions });
    assert.deepEqual(resolve({ enable_thinking: true }), { enable_thinking: true, thinking_budget: 50 });
    for (const options of [{ enable_thinking: false }, { thinking_budget: 512 }, { reasoning_effort: "high" }]) {
      assert.deepEqual(resolve(options), options);
    }
  });
}
