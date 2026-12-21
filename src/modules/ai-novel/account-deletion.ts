import type { ApplicationDatabase } from "../../infrastructure/database/application-database.ts";
import type { StructuredLogger } from "../../infrastructure/logging/pino-logger.module.ts";

export interface DeletionQueue {
  schedule(uid: string, now: Date): Promise<void>;
  cancel(uid: string, now: Date): Promise<boolean>;
  due(now: Date): Promise<string[]>;
  takeExpired(uid: string, now: Date): Promise<boolean>;
  retry(uid: string, now: Date): Promise<void>;
}

export const graceMs = 7 * 24 * 60 * 60 * 1000;
export const batchSize = 10;

// Recheck expiry under the same membership lock as cancellation. Each user
// commits independently, including removing the job and all cloud content.
export async function purgeDueAccounts(db: ApplicationDatabase, logger: StructuredLogger, now = new Date()) {
  const queue = db.aiNovelDeletions;
  for (const uid of await queue.due(now)) {
    try {
      const removed = await db.withAiNovelAccounts([uid], async () => {
        if (!await queue.takeExpired(uid, now)) return false;
        const member = await db.findAppUser("ai_novel", uid);
        if (member?.status !== "PENDING_DELETION") return false;
        await db.deleteAppUserRuntimeData("ai_novel", uid, now.toISOString());
        await db.updateAppUserStatus("ai_novel", uid, "DELETED", now.toISOString());
        return true;
      });
      if (removed) logger.info("ainovel.account.purged", { uid });
    } catch (error) {
      logger.error("ainovel.account.purge_failed", { uid, error });
      await queue.retry(uid, now);
    }
  }
}
