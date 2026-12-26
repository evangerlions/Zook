import { OPENCODE_GO_PROVIDER_KEY, OPENDESIGN_PROVIDER_KEY, STEP_CODING_PLAN_PROVIDER_KEY, MINIMAX_CODING_PLAN_PROVIDER_KEY } from "./shared/llm-provider-type.ts";
import type { CreateApplicationOptions } from "./application-options.ts";
import { ALIYUN_TOKEN_PLAN_PROVIDER_KEY } from "./services/aliyun-token-plan-provider.ts";
import { BAI_PROVIDER_KEY } from "./services/bai-openai-compatible-provider.ts";
import { VOLCENGINE_AGENT_PLAN_PROVIDER_KEY } from "./services/volcengine-agent-plan-provider.ts";
import { VOLCENGINE_PROVIDER_KEY } from "./services/volcengine-provider.ts";

const DEFAULT_CHAT_PROVIDER_KEYS = [
  "bailian",
  "bailian_coding",
  BAI_PROVIDER_KEY,
  "openrouter",
  OPENCODE_GO_PROVIDER_KEY,
  OPENDESIGN_PROVIDER_KEY,
  STEP_CODING_PLAN_PROVIDER_KEY,
  MINIMAX_CODING_PLAN_PROVIDER_KEY,
  ALIYUN_TOKEN_PLAN_PROVIDER_KEY,
  VOLCENGINE_AGENT_PLAN_PROVIDER_KEY,
  VOLCENGINE_PROVIDER_KEY,
];
const DEFAULT_EMBEDDING_PROVIDER_KEYS = [
  "bailian",
  "bailian_coding",
  "openrouter",
  OPENCODE_GO_PROVIDER_KEY,
];

export function resolveRuntimeLlmProviderKeys(
  options: Pick<CreateApplicationOptions, "llmProviders" | "embeddingProviders">,
) {
  return {
    chat: new Set(
      Object.keys(options.llmProviders ?? toProviderRecord(DEFAULT_CHAT_PROVIDER_KEYS)),
    ),
    embedding: new Set(
      Object.keys(
        options.embeddingProviders ?? toProviderRecord(DEFAULT_EMBEDDING_PROVIDER_KEYS),
      ),
    ),
  };
}

function toProviderRecord(keys: string[]): Record<string, true> {
  return Object.fromEntries(keys.map((key) => [key, true]));
}
