import type { KVManager } from "../../infrastructure/kv/kv-manager.ts";
import type { StructuredLogger } from "../../infrastructure/logging/pino-logger.module.ts";
import { withContentSafetyTimeout } from "../../services/content-safety-helpers.ts";

const scope = "ai-novel-compaction";
type Event = "keywordMasked" | "hardTrim" | "failed";

// Shared across API workers; never store dialogue, identifiers or request bodies.
export class CompactionCounters {
  constructor(
    private readonly kv: KVManager,
    private readonly logger?: StructuredLogger,
  ) {}

  record(event: Event, now = Date.now()): Promise<void> {
    const bucket = String(Math.floor(now / 60000));
    return this.kv
      .incrementCounters(scope, bucket, { [event]: 1 }, 1800)
      .catch(() => this.logger?.warn("Failed to record compaction metric", { event }));
  }

  async summary(now = Date.now()) {
    const minute = Math.floor(now / 60000);
    const data = { keywordMasked: 0, hardTrim: 0, failed: 0 };
    try {
      const rows = await withContentSafetyTimeout(
        Promise.all(Array.from({ length: 15 }, (_, i) => this.kv.getCounters(scope, String(minute - i)))),
        1000,
      );
      for (const row of rows) {
        data.keywordMasked += row.keywordMasked ?? 0;
        data.hardTrim += row.hardTrim ?? 0;
        data.failed += row.failed ?? 0;
      }
      return data;
    } catch {
      return null;
    }
  }
}
