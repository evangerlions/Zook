import { OPENDESIGN_BASE_URL, OPENDESIGN_PROVIDER_KEY } from "../shared/llm-provider-type.ts";
import { BailianOpenAICompatibleProvider, type BailianOpenAICompatibleProviderOptions } from "./bailian-openai-compatible-provider.ts";
import type { ResolvedLLMCompletionRequest, ResolvedLLMModel } from "./llm-manager-types.ts";

export class OpenDesignProvider extends BailianOpenAICompatibleProvider {
  constructor(options: BailianOpenAICompatibleProviderOptions = {}) {
    super({
      ...options,
      providerName: OPENDESIGN_PROVIDER_KEY,
      baseUrl: options.baseUrl ?? OPENDESIGN_BASE_URL,
      apiKey: options.apiKey ?? "",
    });
  }

  protected override buildUpstreamHeaders(_model: ResolvedLLMModel, body: Record<string, unknown>): Record<string, string> {
    return { "User-Agent": "Zook/1.0", ...(body.stream === true ? { Accept: "text/event-stream" } : {}) };
  }

  protected override buildChatRequestBody(request: ResolvedLLMCompletionRequest) {
    const body = super.buildChatRequestBody(request);
    if (body.enable_thinking === false && body.thinking == null && body.reasoning_effort == null && body.reasoning == null) {
      body.thinking = { type: "disabled" };
    }
    delete body.enable_thinking;
    return body;
  }
}
