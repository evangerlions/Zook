import type { VersionedAppConfigService } from "../../../services/versioned-app-config.service.ts";
import { invalid, policy, record } from "./protocol.ts";

export const syncConfigKey = "ai_novel.cloud_sync";
const tiers = ["free", "plus", "pro", "max"];
export async function syncSettings(
  configs: VersionedAppConfigService,
  input?: unknown,
) {
  if (input !== undefined) {
    const { enabled, maxBooks } = record(input);
    const limits = record(maxBooks);
    if (typeof enabled !== "boolean") invalid();
    for (const tier of tiers) {
      const limit = limits[tier];
      if (
        typeof limit !== "number" ||
        !Number.isSafeInteger(limit) ||
        limit < 0
      )
        invalid();
    }
    await configs.setValue(
      "ai_novel",
      syncConfigKey,
      JSON.stringify({
        enabled,
        maxBooks: Object.fromEntries(tiers.map((t) => [t, limits[t]])),
      }),
      "云同步作品额度",
    );
  }
  const raw = await configs.getValue("ai_novel", syncConfigKey);
  const revision = await configs.getLatestRevision("ai_novel", syncConfigKey);
  return {
    enabled: policy(raw, "free").enabled,
    revision: revision?.revision ?? 0,
    maxBooks: Object.fromEntries(
      tiers.map((t) => [t, policy(raw, t).maxBooks]),
    ),
  };
}
