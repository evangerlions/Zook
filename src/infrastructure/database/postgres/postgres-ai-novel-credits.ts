import { ApplicationError } from "../../../shared/errors.ts";
import { searchCreditUsers, listCreditGrants } from "./postgres-ai-novel-credit-admin.ts";
import { billingEnvironment } from "../../../modules/billing/billing-environment.ts";
import type { PoolClient } from "pg";
import type { AiNovelCreditsStore, CreditsTransaction, CreditsTransactionOptions } from "../../../modules/ai-novel/credits/ai-novel-credits-model.ts";
import { persistCreditReporting } from "./postgres-credit-reporting.ts";
import { readAiNovelUsage } from "./postgres-ai-novel-usage.ts";
import { withPostgresCreditClient } from "./postgres-credit-client.ts";

/** Per-user row locks, never the application's global advisory lock. */
export class PostgresAiNovelCreditsStore implements AiNovelCreditsStore {
  // Savepoints belong to the connection. Keep sibling operations in a
  // Promise.all from interleaving their read/modify/write cycles.
  private readonly pending = new WeakMap<PoolClient, Promise<void>>();

  constructor(private readonly connect: () => Promise<PoolClient>,
    private readonly current: () => PoolClient | undefined = () => undefined) {}

  async drain(client: PoolClient): Promise<void> {
    // Promise.all can reject before its siblings finish using the same connection.
    while (this.pending.has(client)) await this.pending.get(client);
  }

  async transact<T>(userId: string, jobId: string, work: (state: CreditsTransaction) => T, options?: CreditsTransactionOptions): Promise<T> {
    const environment = billingEnvironment();
    const signal = options?.signal;
    signal?.throwIfAborted();
    const existing = this.current();
    const run = async (client: PoolClient) => {
      signal?.throwIfAborted();
      try {
        await client.query(existing ? "SAVEPOINT credit_change" : "BEGIN");
        if (!existing && options?.deadlineAt !== undefined) {
          // Bound lock waits on the PostgreSQL side even after the client disconnects.
          const remainingMs = Math.max(1, options.deadlineAt - Date.now());
          await client.query("SELECT set_config('statement_timeout', $1, true)", [`${remainingMs}ms`]);
        }
        await client.query("INSERT INTO zook_ai_novel_credit_accounts(user_id,environment) VALUES($1,$2) ON CONFLICT DO NOTHING", [userId,environment]);
        const account = await client.query("SELECT payload FROM zook_ai_novel_credit_accounts WHERE user_id=$1 AND environment=$2 FOR UPDATE", [userId,environment]);
        const job = jobId ? await client.query("SELECT payload FROM zook_ai_novel_credit_jobs WHERE user_id=$1 AND job_id=$2 AND environment=$3", [userId, jobId, environment]) : undefined;
        const state: CreditsTransaction = { account: account.rows[0]?.payload ?? undefined, job: job?.rows[0]?.payload ?? undefined };
        const result = work(state);
        if (state.account) await client.query("UPDATE zook_ai_novel_credit_accounts SET payload=$2::jsonb, updated_at=now() WHERE user_id=$1 AND environment=$3", [userId, JSON.stringify(state.account), environment]);
        if (state.job) await client.query("INSERT INTO zook_ai_novel_credit_jobs(user_id,job_id,payload,environment) VALUES($1,$2,$3::jsonb,$4) ON CONFLICT(user_id,environment,job_id) DO UPDATE SET payload=EXCLUDED.payload, updated_at=now()", [userId, jobId, JSON.stringify(state.job), environment]);
        await persistCreditReporting(client, userId, state);
        signal?.throwIfAborted();
        await client.query(existing ? "RELEASE SAVEPOINT credit_change" : "COMMIT");
        return result;
      } catch (error) {
        // An aborted transaction's client was discarded and PostgreSQL rolls it back.
        if (existing) {
          await client.query("ROLLBACK TO SAVEPOINT credit_change");
          await client.query("RELEASE SAVEPOINT credit_change");
        } else if (!signal?.aborted) await client.query("ROLLBACK");
        signal?.throwIfAborted();
        if (error && typeof error === "object" && "constraint" in error && error.constraint === "zook_ai_novel_admin_credit_grant_key") {
          throw new ApplicationError(409, "AINOVEL_CREDITS_JOB_CONFLICT", "Grant key was already used for another user.");
        }
        throw error;
      }
    };
    if (existing) {
      const previous = this.pending.get(existing) ?? Promise.resolve();
      const result = previous.then(() => run(existing));
      const tail = result.then(() => {}, () => {});
      this.pending.set(existing, tail);
      try {
        return await result;
      } finally {
        if (this.pending.get(existing) === tail) this.pending.delete(existing);
      }
    }
    return withPostgresCreditClient(this.connect, signal, run);
  }

  async searchUsers(field: import("../../../modules/ai-novel/credits/admin-credit-search.ts").CreditUserSearchField, term: string) {
    const existing = this.current();
    if (existing) return searchCreditUsers(existing, field, term);
    const client = await this.connect();
    try { return await searchCreditUsers(client, field, term); } finally { client.release(); }
  }

  async listAdminGrants(offset: number, limit: number) {
    const existing = this.current();
    if (existing) return listCreditGrants(existing, offset, limit);
    const client = await this.connect();
    try { return await listCreditGrants(client, offset, limit); } finally { client.release(); }
  }

  async readUsageReport(filter: { from: string; to: string; userId?: string }) {
    const existing = this.current();
    if (existing) return readAiNovelUsage(existing, filter);
    const client = await this.connect();
    try {
      await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
      const result = await readAiNovelUsage(client, filter);
      await client.query("COMMIT");
      return result;
    } catch (error) { await client.query("ROLLBACK"); throw error; }
    finally { client.release(); }
  }
}
