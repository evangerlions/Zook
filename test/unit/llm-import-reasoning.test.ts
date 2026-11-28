import assert from "node:assert/strict";
import test from "node:test";
import { IMPORT_LOW_REASONING_OPTION, resolveImportReasoningOptions } from "../../src/services/llm-import-reasoning.ts";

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
      const providerOptions = { ...thinking, [IMPORT_LOW_REASONING_OPTION]: true };
      const upstreamOptions = resolveImportReasoningOptions({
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
