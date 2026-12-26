export const OPENCODE_GO_PROVIDER_KEY = "opencode_go";
export const OPENCODE_GO_BASE_URL = "https://opencode.ai/inference/go/openai/v1";

export const OPENDESIGN_PROVIDER_KEY = "opendesign";
export const OPENDESIGN_BASE_URL = "https://amr-link.open-design.ai/v1";

export const MINIMAX_CODING_PLAN_PROVIDER_KEY = "minimax_coding_plan";
export const MINIMAX_CODING_PLAN_BASE_URL = "https://api.minimax.cn/v1";
export const MINIMAX_CODING_PLAN_GLOBAL_BASE_URL = "https://api.minimax.io/v1";

export const STEP_CODING_PLAN_PROVIDER_KEY = "step_coding_plan";
export const STEP_CODING_PLAN_GLOBAL_BASE_URL = "https://api.stepfun.ai/step_plan/v1";
export const STEP_CODING_PLAN_BASE_URL = "https://api.stepfun.com/step_plan/v1";

/** Existing provider keys are also their historical adapter identifiers. */
export const LLM_PROVIDER_TYPES = [
  "bailian", "bailian_coding", "bai", "openrouter", OPENCODE_GO_PROVIDER_KEY,
  "bailian_token_plan", "volcengine_agent_plan", "volcengine", OPENDESIGN_PROVIDER_KEY,
  STEP_CODING_PLAN_PROVIDER_KEY, MINIMAX_CODING_PLAN_PROVIDER_KEY,
] as const;

export type LlmProviderType = typeof LLM_PROVIDER_TYPES[number];

export function resolveLlmProviderType(key: string, type?: unknown): string | undefined {
  if (type === undefined) return LLM_PROVIDER_TYPES.find((item) => item === key);
  const candidate = type;
  if (typeof candidate !== "string" || !LLM_PROVIDER_TYPES.some((item) => item === candidate)) {
    throw new Error(`Unsupported LLM provider type for ${key}: ${String(candidate)}`);
  }
  return candidate;
}
