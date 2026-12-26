import { MINIMAX_CODING_PLAN_BASE_URL, MINIMAX_CODING_PLAN_PROVIDER_KEY } from "../shared/llm-provider-type.ts";
import { BailianOpenAICompatibleProvider, type BailianOpenAICompatibleProviderOptions } from "./bailian-openai-compatible-provider.ts";
import { isRecord } from "./bailian-openai-compatible-utils.ts";
import type { ResolvedLLMCompletionRequest, ResolvedLLMModel } from "./llm-manager-types.ts";

export class MiniMaxCodingPlanProvider extends BailianOpenAICompatibleProvider {
  constructor(options: BailianOpenAICompatibleProviderOptions = {}) {
    super({
      ...options,
      providerName: MINIMAX_CODING_PLAN_PROVIDER_KEY,
      baseUrl: options.baseUrl ?? MINIMAX_CODING_PLAN_BASE_URL,
      apiKey: options.apiKey ?? "",
    });
  }

  protected override buildUpstreamHeaders(_model: ResolvedLLMModel, body: Record<string, unknown>) {
    return { "User-Agent": "Zook/1.0", ...(body.stream === true ? { Accept: "text/event-stream" } : {}) };
  }

  protected override buildChatRequestBody(request: ResolvedLLMCompletionRequest) {
    const body = super.buildChatRequestBody(request);
    const reasoning = isRecord(body.reasoning) ? body.reasoning : {};
    const effort = body.reasoning_effort ?? reasoning.effort;
    const disabled = effort === "none" || body.enable_thinking === false || reasoning.enabled === false ||
      (isRecord(body.thinking) && body.thinking.type === "disabled");
    // Only DeepSeek-Flash can disable thinking on M Plan. MiniMax models require adaptive thinking.
    if (disabled) body.reasoning_effort = body.model === "DeepSeek-Flash" ? "none" : "low";
    else if (effort != null) body.reasoning_effort = effort;
    if (body.max_tokens != null) body.max_completion_tokens = body.max_tokens;
    if (body.reasoning_effort !== "none") delete body.temperature;
    delete body.top_p;
    delete body.max_tokens;
    delete body.enable_thinking;
    delete body.reasoning;
    delete body.thinking;
    delete body.thinking_budget;
    return body;
  }
}
