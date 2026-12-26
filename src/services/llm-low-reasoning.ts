import { MINIMAX_CODING_PLAN_PROVIDER_KEY, OPENCODE_GO_PROVIDER_KEY, STEP_CODING_PLAN_PROVIDER_KEY } from "../shared/llm-provider-type.ts";
import type { ResolvedLLMCompletionRequest } from "./llm-manager-types.ts";
import { isRecord } from "./bailian-openai-compatible-utils.ts";

// Check the actual selected route, including retries and fallbacks. Some older
// model releases reject effort or map low to high.

// Go IDs and supported effort levels from https://opencode.ai/inference/go/v1/models.
// Leave unknown and toggle-only models at their upstream defaults.
const goLowEffortModels = new Set([
  "glm-5.3", "glm-5.3-fast",
  "glm-5.3-flash", "glm-5.4", "kimi-k3.1-pro", "kimi-k3.1-pro-fast", "kimi-k3.2-flash",
  "qwen3.8-max", "qwen3.8-flash", "qwen4-max", "minimax-m3.1-flash", "minimax-m4",
  "grok-4.7", "gpt-5.6-luna", "gpt-6-luna", "claude-haiku-5-5", "gemini-4-argon",
  "step-5", "beam-contributor", "subq-savant-1.4", "subq-savant-1.5",
]);

const stepPlanLowEffortModels = new Set([
  "step-5", "step-3.7-flash", "step-3.5-flash-2603", "step-3.5-flash",
]);

const openRouterLowEffortModels = new Set([
  "deepseek/deepseek-v4-pro-0813",
  "moonshotai/kimi-k3.1-pro",
  "z-ai/glm-5.3",
  "z-ai/glm-5.3-flash",
]);

const bailianLowEffortModels = new Set([
  "qwen4-max", "qwen3.6-flash", "qwen3.8-max-0902", "kimi-k3", "glm-5.3-flash",
  "deepseek-v4-pro-0813", "glm-5.3", "kimi-k3.1-pro", "qwen3.8-flash", "qwen3.8-max",
]);

const arkLowEffortModels = new Set([
  "doubao-seed-evolving", "doubao-seed-2.0-pro", "doubao-seed-2-0-pro-260215",
  "doubao-seed-2.1-pro", "doubao-seed-2.1-lite", "doubao-seed-2.1-turbo",
  "doubao-seed-2-1-pro-260915", "doubao-seed-2-1-lite-260915",
  "doubao-seed-2-1-pro-260628", "doubao-seed-2-1-turbo-260628",
  "glm-5.3", "glm-5-2-260617", "deepseek-v4-pro",
  "deepseek-v4-pro-ga-260813",
  "glm-5.3-flash", "glm-5-3-flash-260828", "kimi-k3.1-pro", "kimi-k3-1-pro-261024",
]);

const baiLowEffortModels = new Set([
  "glm-5.3-flash", "glm-5.3", "deepseek-v4-pro", "qwen3.8-flash", "qwen3.8-max",
]);

export function resolveLowReasoningOptions(
  request: ResolvedLLMCompletionRequest,
): Record<string, unknown> | undefined {
  const options = request.providerOptions;
  const reasoning = isRecord(options?.reasoning) ? options.reasoning : {};
  const thinking = isRecord(options?.thinking) ? options.thinking : {};
  if (options?.enable_thinking === false || reasoning.enabled === false ||
      thinking.type === "disabled" || options?.reasoning_effort === "none" ||
      reasoning.effort === "none") return options;

  // Evaluate each actual route, never the original request before fallback.
  // Flash ignores thinking_budget. Never cap total output to limit reasoning.
  const { provider, adapterType, providerModel, resolvedModelKey } = request.model;
  const adapter = adapterType ?? provider;
  if ((adapter === MINIMAX_CODING_PLAN_PROVIDER_KEY && providerModel === "DeepSeek-Flash") ||
      (providerModel.startsWith("ep-") && resolvedModelKey === "deepseek-v4-flash") ||
      /^(?:deepseek\/)?deepseek-v4(?:[.-]\d+)?-flash(?:$|[-:])/i.test(providerModel)) {
    const forwarded = { ...options };
    delete forwarded.reasoning;
    delete forwarded.thinking;
    delete forwarded.thinking_budget;
    delete forwarded.reasoning_effort;
    if (adapter === "openrouter") {
      delete forwarded.enable_thinking;
      const normalized: Record<string, unknown> = { ...reasoning, enabled: true, effort: "low" };
      delete normalized.max_tokens;
      return { ...forwarded, reasoning: normalized };
    }
    if (adapter === "volcengine" || adapter === "volcengine_agent_plan") {
      forwarded.thinking = { type: "enabled" };
      delete forwarded.enable_thinking;
    }
    if (adapter === "bailian" || adapter === "bailian_token_plan" || adapter === "bailian_coding") {
      forwarded.enable_thinking = true;
    }
    return { ...forwarded, reasoning_effort: "low" };
  }
  if (options?.reasoning_effort != null || reasoning.effort != null || reasoning.max_tokens != null ||
      options?.thinking_budget != null || thinking.budget_tokens != null) return options;

  switch (adapter) {
    case MINIMAX_CODING_PLAN_PROVIDER_KEY:
      if (!["MiniMax-M4", "MiniMax-M3.1-Flash"].includes(providerModel)) return options;
      break;
    case STEP_CODING_PLAN_PROVIDER_KEY:
      if (!stepPlanLowEffortModels.has(providerModel)) return options;
      break;
    case OPENCODE_GO_PROVIDER_KEY:
      if (providerModel === "qwen3.7-plus") return { ...options, thinking_budget: 512 };
      if (providerModel === "kimi-k3") return { ...options, reasoning_effort: "max" };
      if (providerModel === "muse-ember-1.1") return { ...options, reasoning_effort: "minimal" };
      if (["deepseek-v4-pro", "hy4", "hy4-flash"].includes(providerModel)) {
        return { ...options, reasoning_effort: "high" };
      }
      if (!goLowEffortModels.has(providerModel)) return options;
      break;
    case "openrouter": {
      const budgetOnly = providerModel === "qwen/qwen3.7-flash";
      if (!budgetOnly && !openRouterLowEffortModels.has(providerModel)) return options;
      const effort = budgetOnly ? "minimal" : "low";
      const forwarded = { ...options };
      delete forwarded.enable_thinking;
      return { ...forwarded, reasoning: { ...reasoning, enabled: true, effort } };
    }
    case "bailian":
    case "bailian_token_plan":
      // Budget-only Qwen routes. A one-token budget intermittently yielded empty text on 3.6 Plus.
      if (["qwen3.6-plus", "qwen3.7-plus", "qwen3.7-max"].includes(providerModel)) {
        return { ...options, thinking_budget: 512 };
      }
      // Bailian maps low and medium to high on GLM 5.2.
      if (providerModel === "glm-5.2") {
        return { ...options, reasoning_effort: "high" };
      }
      if (!bailianLowEffortModels.has(providerModel)) return options;
      break;
    case "volcengine":
    case "volcengine_agent_plan": {
      // Dedicated Ark endpoint IDs do not encode the upstream model name.
      const model = providerModel.startsWith("ep-") ? resolvedModelKey : providerModel;
      if (!arkLowEffortModels.has(model)) return options;
      break;
    }
    case "bai":
      if (providerModel === "glm-5.2") return { ...options, reasoning_effort: "high" };
      // B.AI exposes only max on Kimi K3.
      if (providerModel === "kimi-k3") return { ...options, reasoning_effort: "max" };
      if (!baiLowEffortModels.has(providerModel)) return options;
      break;
    default:
      return options;
  }
  return { ...options, reasoning_effort: "low" };
}
