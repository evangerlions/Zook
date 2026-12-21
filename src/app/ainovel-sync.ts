import { hasAiNovelBillingTier } from "../modules/billing/ainovel-billing-catalog.ts";
import { countSync } from "../modules/ai-novel/storage/health.ts";
import type { ApplicationDatabase } from "../infrastructure/database/application-database.ts";
import type { StructuredLogger } from "../infrastructure/logging/pino-logger.module.ts";
import type { AiNovelBillingService } from "../services/ainovel-billing.service.ts";
import type { HttpRequest } from "../shared/types.ts";
import { getHeader } from "../shared/utils.ts";
import { policy, record } from "../modules/ai-novel/sync/protocol.ts";

const tiers: readonly string[] = ["free", "plus", "pro", "max"];

export function syncAction(request: Pick<HttpRequest, "path" | "method">) {
  const path =
    /^\/api\/v1\/ai_novel\/sync\/(status|consent|mode|operations|changes|list)$/.exec(
      request.path,
    );
  return request.method === "POST" ? path?.[1] : undefined;
}

export async function handleCloudSync(
  database: ApplicationDatabase,
  billing: AiNovelBillingService,
  logger: StructuredLogger,
  request: HttpRequest,
  uid: string,
  region: string,
  action: string,
) {
  const start = Date.now();
  let outcome: unknown = "error";
  const metadata = {
    uid,
    did: getHeader(request.headers, "x-did"),
    requestId: request.requestId,
    action,
  };
  try {
    const config = (
      await database.findAppConfig("ai_novel", "ai_novel.cloud_sync")
    )?.configValue;
    if (!policy(config, "free").enabled) {
      outcome = "DISABLED";
      return { status: "DISABLED" };
    }
    const member = await billing.getMembership(uid);
    const tier = member.active && member.tier ? member.tier : "free";
    const limits = policy(config, tier);
    const result = await database.cloudSync(
      JSON.stringify([region, uid]),
      limits,
      action,
      record(request.body),
    );
    outcome = result.status;
    if (
      result.status !== "ok" ||
      (action !== "status" && action !== "changes")
    ) {
      logger.info("ainovel.sync.result", {
        ...metadata,
        result: result.status,
      });
    }
    if (
      result.status === "OVER_QUOTA" ||
      (result.status === "ok" &&
        ["status", "mode", "consent", "list"].includes(action))
    ) {
      // A quota in Admin alone does not make a membership purchasable.
      const rank = tiers.indexOf(tier);
      const count = Number(result.bookCount);
      const canUpgrade =
        rank >= 0 &&
        tiers.slice(rank + 1).some((next) => {
          if (!hasAiNovelBillingTier(next)) return false;
          const capacity = policy(config, next).maxBooks;
          return capacity > limits.maxBooks && capacity >= count;
        });
      return {
        ...result,
        canUpgrade,
      };
    }
    return result;
  } catch (error) {
    logger.warn("ainovel.sync.failed", metadata);
    throw error;
  } finally {
    countSync(region, outcome, Date.now() - start);
  }
}
