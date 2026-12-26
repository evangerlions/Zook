import { buildOpenCodeUpstreamHeaders } from "./opencode-upstream-headers.ts";
import type { ResolvedLLMModel } from "./llm-manager-types.ts";
import { OPENCODE_GO_BASE_URL, OPENCODE_GO_PROVIDER_KEY } from "../shared/llm-provider-type.ts";
import { BailianOpenAICompatibleProvider } from "./bailian-openai-compatible-provider.ts";
import type { BailianOpenAICompatibleProviderOptions } from "./bailian-openai-compatible-types.ts";
import type { ResolvedLLMCompletionRequest } from "./llm-manager.ts";

// Only these Go models list "none" as an effort. Others may require reasoning.
const goNoneEffortModels = new Set(["hy4", "hy4-flash", "gpt-5.6-luna", "gpt-6-luna"]);
const goToggleModels = new Set([
  "claude-haiku-5-5", "minimax-m3", "qwen3.8-max", "qwen3.8-flash", "qwen3.7-plus",
  "qwen4-max", "longcat-2.5", "deepseek-v4.1-flash-fast",
]);

export class OpenCodeGoProvider extends BailianOpenAICompatibleProvider {
  constructor(options: BailianOpenAICompatibleProviderOptions = {}) {
    super({
      ...options,
      providerName: OPENCODE_GO_PROVIDER_KEY,
      baseUrl: options.baseUrl ?? OPENCODE_GO_BASE_URL,
      apiKey: options.apiKey ?? "",
    });
  }

  protected override buildUpstreamHeaders(
    model: ResolvedLLMModel, body: Record<string, unknown>,
  ): Record<string, string> {
    return buildOpenCodeUpstreamHeaders(model.upstreamHeaders, body);
  }

  protected override buildChatRequestBody(request: ResolvedLLMCompletionRequest) {
    const body = super.buildChatRequestBody(request);
    const model = request.model.providerModel;
    if (goToggleModels.has(model) && body.reasoning_effort == null && body.thinking == null &&
        body.reasoning == null) return body;
    if (goNoneEffortModels.has(model) && body.enable_thinking === false && body.reasoning_effort == null &&
        body.reasoning == null && body.thinking == null) {
      body.reasoning_effort = "none";
    }
    delete body.enable_thinking;
    return body;
  }
}
