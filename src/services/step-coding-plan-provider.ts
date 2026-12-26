import { STEP_CODING_PLAN_BASE_URL, STEP_CODING_PLAN_PROVIDER_KEY } from "../shared/llm-provider-type.ts";
import { BailianOpenAICompatibleProvider, type BailianOpenAICompatibleProviderOptions } from "./bailian-openai-compatible-provider.ts";
import { isRecord } from "./bailian-openai-compatible-utils.ts";
import type { ResolvedLLMCompletionRequest, ResolvedLLMModel } from "./llm-manager-types.ts";

export class StepCodingPlanProvider extends BailianOpenAICompatibleProvider {
  constructor(options: BailianOpenAICompatibleProviderOptions = {}) {
    super({
      ...options,
      providerName: STEP_CODING_PLAN_PROVIDER_KEY,
      baseUrl: options.baseUrl ?? STEP_CODING_PLAN_BASE_URL,
      apiKey: options.apiKey ?? "",
    });
  }

  protected override buildUpstreamHeaders(_model: ResolvedLLMModel, body: Record<string, unknown>) {
    return { "User-Agent": "Zook/1.0", ...(body.stream === true ? { Accept: "text/event-stream" } : {}) };
  }

  protected override buildChatRequestBody(request: ResolvedLLMCompletionRequest) {
    const body = super.buildChatRequestBody(request);
    // Step Plan Chat Completions accepts a top-level effort. Only DeepSeek supports "none".
    const reasoning = isRecord(body.reasoning) ? body.reasoning : {};
    const disabled = body.enable_thinking === false || reasoning.enabled === false ||
      (isRecord(body.thinking) && body.thinking.type === "disabled");
    if (body.reasoning_effort == null) {
      if (disabled) body.reasoning_effort = body.model === "deepseek-v4.1-flash" ? "none" : "low";
      else if (reasoning.effort != null) body.reasoning_effort = reasoning.effort;
    }
    delete body.enable_thinking;
    delete body.reasoning;
    delete body.thinking;
    delete body.thinking_budget;
    return body;
  }
}
