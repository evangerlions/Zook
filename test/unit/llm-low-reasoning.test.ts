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
  for (const providerModel of ["ep-other", "deepseek-v4-flash-260425"]) {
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
