import { batchSize, graceMs, type DeletionQueue } from "../modules/ai-novel/account-deletion.ts";

export class InMemoryDeletionQueue implements DeletionQueue {
  private readonly jobs = new Map<string, { expires: number; next: number }>();

  async transaction<T>(uids: readonly string[], run: () => Promise<T>) {
    const before = uids.map(uid => [uid, structuredClone(this.jobs.get(uid))] as const);
    try {
      return await run();
    } catch (error) {
      for (const [uid, job] of before) {
        if (job) this.jobs.set(uid, job);
        else this.jobs.delete(uid);
      }
      throw error;
    }
  }

  async schedule(uid: string, now: Date) {
    const expires = now.getTime() + graceMs;
    if (!this.jobs.has(uid)) this.jobs.set(uid, { expires, next: expires });
  }

  async cancel(uid: string, now: Date) {
    const job = this.jobs.get(uid);
    return !!job && job.expires > now.getTime() && this.jobs.delete(uid);
  }

  async due(now: Date) {
    return [...this.jobs].filter(([, job]) => job.next <= now.getTime()).slice(0, batchSize).map(([uid]) => uid);
  }

  async takeExpired(uid: string, now: Date) {
    const job = this.jobs.get(uid);
    return !!job && job.next <= now.getTime() && this.jobs.delete(uid);
  }

  async retry(uid: string, now: Date) {
    const job = this.jobs.get(uid);
    if (job && job.expires <= now.getTime()) job.next = now.getTime() + 300000;
  }
}
