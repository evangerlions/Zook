import { billingEnvironment } from "../../billing/billing-environment.ts";

const STANDARD_REQUEST_LIMIT = 6;

/** In-process request admission for one application instance. */
export class AiNovelRequestConcurrency {
  private readonly active = new Map<string, Map<string, { requestId: string; coldBatch: boolean }>>();

  tryAcquire(userId: string, jobId: string, requestId: string, coldBatchLimit?: number): boolean {
    const key = this.accountKey(userId);
    const requests = this.active.get(key) ?? new Map();
    if (requests.has(jobId)) return false;
    const coldBatch = coldBatchLimit !== undefined;
    const count = [...requests.values()].filter((request) => request.coldBatch === coldBatch).length;
    if (count >= (coldBatchLimit ?? STANDARD_REQUEST_LIMIT)) return false;
    requests.set(jobId, { requestId, coldBatch });
    this.active.set(key, requests);
    return true;
  }

  release(userId: string, jobId: string, requestId: string): void {
    const key = this.accountKey(userId);
    const requests = this.active.get(key);
    if (requests?.get(jobId)?.requestId === requestId) requests.delete(jobId);
    if (requests?.size === 0) this.active.delete(key);
  }

  private accountKey(userId: string): string {
    return `${billingEnvironment()}:${userId}`;
  }
}
