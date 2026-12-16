import type { ResolvedLLMCompletionRequest } from "./llm-manager-types.ts";
import { isRecord } from "./bailian-openai-compatible-utils.ts";

export const LOW_REASONING_OPTION = "zookLowReasoning";

const openRouterLowEffortModels = new Set([
  "deepseek/deepseek-v4-flash-0731",
  "deepseek/deepseek-v4.1-flash",
  "deepseek/deepseek-v4.1-flash-1017",
  "deepseek/deepseek-v4-pro-0813",
  "moonshotai/kimi-k3.1-pro",
  "z-ai/glm-5.3",
  "z-ai/glm-5.3-flash",
]);

const bailianLowEffortModels = new Set([
  "deepseek-v4-flash-0731", "deepseek-v4.1-flash", "deepseek-v4.1-flash-1017",
  "deepseek-v4-pro-0813", "glm-5.3", "kimi-k3.1-pro", "qwen3.8-flash", "qwen3.8-max",
]);

const arkLowEffortModels = new Set([
  "deepseek-v4-flash-ga-260731", "deepseek-v4-pro-ga-260813",
  "deepseek-v4.1-flash", "deepseek-v4.1-flash-economy",
  "deepseek-v4-1-flash-261017", "deepseek-v4-1-flash-260910", "deepseek-v4-1-flash-economy-261017",
  "glm-5.3-flash", "glm-5-3-flash-260828", "kimi-k3.1-pro", "kimi-k3-1-pro-261024",
]);

export function resolveLowReasoningOptions(
  request: ResolvedLLMCompletionRequest,
): Record<string, unknown> | undefined {
  const options = request.providerOptions;
  if (!options || !(LOW_REASONING_OPTION in options)) return options;

  const forwarded = { ...options };
  const scope = forwarded[LOW_REASONING_OPTION];
  delete forwarded[LOW_REASONING_OPTION];
  // true targets every supported model. A logical model key limits the override on fallback.
  if (scope !== true && scope !== request.model.modelKey) {
    return forwarded;
  }
  const reasoning = isRecord(forwarded.reasoning) ? forwarded.reasoning : {};
  const thinking = isRecord(forwarded.thinking) ? forwarded.thinking : {};
  if (forwarded.enable_thinking !== true && reasoning.enabled !== true && thinking.type !== "enabled") {
    return forwarded;
  }

  const { provider, adapterType, providerModel } = request.model;
  const adapter = adapterType ?? provider;
  if (adapter === "openrouter" && openRouterLowEffortModels.has(providerModel)) {
    delete forwarded.enable_thinking;
    return { ...forwarded, reasoning: { ...reasoning, enabled: true, effort: "low" } };
  }
  if (
    ((adapter === "bailian" || adapter === "bailian_token_plan") && bailianLowEffortModels.has(providerModel)) ||
    ((adapter === "volcengine" || adapter === "volcengine_agent_plan") && arkLowEffortModels.has(providerModel))
  ) {
    return { ...forwarded, reasoning_effort: "low" };
  }
  return forwarded;
}
