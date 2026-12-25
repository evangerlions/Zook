import { addCatalogModels } from "./llm-model-catalog.ts";
import type { LlmServiceConfig } from "../shared/types.ts";
import type { CommonLlmConfigService } from "./common-llm-config.service.ts";
import type { CommonPasswordConfigService } from "./common-password-config.service.ts";
import {
  BAI_GLM_5_3_FLASH_MODEL,
  BAI_PROVIDER_KEY,
  DEFAULT_BAI_BASE_URL,
} from "./bai-openai-compatible-provider.ts";

export const BAI_API_KEY_PASSWORD_KEY = "bai.api_key";
export const BAI_API_KEY_REFERENCE = `{{zook.ps.${BAI_API_KEY_PASSWORD_KEY}}}`;
export const BAI_GLM_5_3_FLASH_MODEL_KEY = "glm-5.3-flash";

export async function importBaiConfig(
  llmConfigService: CommonLlmConfigService,
  passwordConfigService: CommonPasswordConfigService,
): Promise<boolean> {
  if (!await passwordConfigService.getValue(BAI_API_KEY_PASSWORD_KEY)) {
    return false;
  }

  const imported = addBaiConfig(await llmConfigService.getCurrentConfig());
  if (!imported) {
    return false;
  }

  // This importer owns providers/models, not the latest Admin header policy.
  await llmConfigService.updateConfig({ ...imported, upstreamHeaders: undefined }, "import B.AI from PASSWORDS");
  return true;
}

export function addBaiConfig(
  current: LlmServiceConfig,
): LlmServiceConfig | undefined {
  const hasProvider = current.providers.some(
    (provider) => provider.key === BAI_PROVIDER_KEY,
  );
  if (hasProvider) return undefined;

  return {
    ...current,
    providers: [
      ...current.providers,
      {
        key: BAI_PROVIDER_KEY, label: "B.AI", enabled: true,
        baseUrl: DEFAULT_BAI_BASE_URL, apiKey: BAI_API_KEY_REFERENCE, timeoutMs: 60_000,
      },
    ],
    models: addCatalogModels(current.models, [{
      key: BAI_GLM_5_3_FLASH_MODEL_KEY, label: "GLM 5.3 Flash", kind: "chat", strategy: "fixed",
      routes: [{ provider: BAI_PROVIDER_KEY, providerModel: BAI_GLM_5_3_FLASH_MODEL, enabled: true, weight: 100 }],
    }]),
  };
}
