import assert from "node:assert/strict";
import test from "node:test";
import { LOW_REASONING_OPTION, resolveLowReasoningOptions } from "../../src/services/llm-low-reasoning.ts";

for (const [adapter, model, supportsLow] of [
  ["bailian", "deepseek-v4-flash-0731", true],
  ["bailian_token_plan", "deepseek-v4.1-flash", true],
  ["volcengine", "deepseek-v4-1-flash-261017", true],
  ["volcengine_agent_plan", "deepseek-v4.1-flash-economy", true],
  ["volcengine", "deepseek-v4-flash-260425", false],
  ["bailian", "qwen3.6-flash", false],
] as const) {
  test(`${adapter}/${model} applies low only with thinking enabled and model support`, () => {
    for (const enabled of [true, false]) {
      const thinking = adapter === "volcengine" ? { thinking: { type: enabled ? "enabled" : "disabled" } }
        : { enable_thinking: enabled };
      const providerOptions = { ...thinking, [LOW_REASONING_OPTION]: true };
      const upstreamOptions = resolveLowReasoningOptions({
        model: { provider: adapter, modelKey: "fixture", resolvedModelKey: "fixture", providerModel: model },
        messages: [],
        providerOptions,
      });
      assert.deepEqual(upstreamOptions, {
        ...thinking,
        ...(enabled && supportsLow ? { reasoning_effort: "low" } : {}),
      });
    }
  });
}

test("model-specific effort follows the logical key and is stripped on fallback", () => {
  const providerOptions = { enable_thinking: true, [LOW_REASONING_OPTION]: "deepseek-v4-flash" };
  function resolve(provider: string, modelKey: string, providerModel: string) {
    return resolveLowReasoningOptions({
      model: { provider, modelKey, resolvedModelKey: modelKey, providerModel },
      messages: [],
      providerOptions,
    });
  }
  assert.deepEqual(resolve("volcengine_agent_plan", "deepseek-v4-flash", "deepseek-v4.1-flash"),
    { enable_thinking: true, reasoning_effort: "low" });
  assert.deepEqual(resolve("openrouter", "deepseek-v4-flash", "deepseek/deepseek-v4.1-flash-1017"),
    { reasoning: { enabled: true, effort: "low" } });
  assert.deepEqual(resolve("volcengine_agent_plan", "deepseek-v4-pro", "deepseek-v4-pro-ga-260813"),
    { enable_thinking: true });
  assert.deepEqual(resolve("bai", "deepseek-v4-flash", "deepseek-v4.1-flash"),
    { enable_thinking: true });
});
