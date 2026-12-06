import type { Pool, PoolClient, QueryResultRow } from "pg";
import type { OpsHealthStore, OpsLlmCounts, OpsSqlHealth } from "../../../modules/ops/ops-health.ts";
import { withPostgresCreditClient } from "./postgres-credit-client.ts";
import { ApplicationError } from "../../../shared/errors.ts";

const deadlineMs = 1_500;
export const zookRequestLockKey = 20260403;
export const zookAppPoolName = "zook-application";


export class PostgresOpsHealth implements OpsHealthStore {
  constructor(private readonly pool: Pool, private readonly diagnostics: Pool) {}

  async sql(): Promise<OpsSqlHealth> {
    const { totalCount: total, idleCount: idle, waitingCount: waiting } = this.pool;
    const started = performance.now();
    let checkoutMs = 0;
    const [live, blockers] = await Promise.allSettled([
      this.bounded(this.pool, async client => {
        checkoutMs = Math.round(performance.now() - started);
        await client.query("SELECT 1");
      }),
      this.bounded(this.diagnostics, async client => (await client.query<{
        oldest_idle_ms: number;
        blocked_sessions: number;
        request_lock_waiters: number;
        request_lock_oldest_idle_ms: number;
      }>(`
        WITH sessions AS MATERIALIZED (
          SELECT pid, state, state_change, wait_event_type, application_name
          FROM pg_stat_activity WHERE datname = current_database() AND pid <> pg_backend_pid()
        ), request_lock AS MATERIALIZED (
          SELECT locks.granted, sessions.*
          FROM pg_locks AS locks JOIN sessions USING (pid)
          WHERE locks.locktype = 'advisory' AND locks.classid = 0 AND locks.objid = $1::oid
            AND locks.objsubid = 1 AND sessions.application_name = $2
        )
        SELECT COALESCE(MAX(EXTRACT(EPOCH FROM (clock_timestamp() - state_change)) * 1000)
                 FILTER (WHERE state LIKE 'idle in transaction%'), 0)::float8 AS oldest_idle_ms,
               COUNT(*) FILTER (WHERE wait_event_type = 'Lock' AND cardinality(pg_blocking_pids(pid)) > 0)::int AS blocked_sessions,
               (SELECT COUNT(*)::int FROM request_lock WHERE NOT granted) AS request_lock_waiters,
               (SELECT COALESCE(MAX(EXTRACT(EPOCH FROM (clock_timestamp() - state_change)) * 1000), 0)::float8
                  FROM request_lock WHERE granted AND state LIKE 'idle in transaction%') AS request_lock_oldest_idle_ms
        FROM sessions
      `, [zookRequestLockKey, zookAppPoolName])).rows[0]!),
    ]);
    return {
      status: live.status === "fulfilled" ? "ok" : "unavailable",
      pool: { total, idle, waiting, checkoutMs: live.status === "fulfilled" ? checkoutMs : Math.round(performance.now() - started) },
      blockers: blockers.status === "fulfilled" ? {
        oldestIdleTransactionMs: Math.round(blockers.value.oldest_idle_ms),
        blockedSessions: blockers.value.blocked_sessions,
        requestLockWaiters: blockers.value.request_lock_waiters,
        requestLockOldestIdleMs: Math.round(blockers.value.request_lock_oldest_idle_ms),
      } : null,
    };
  }

  async feedback() {
    const row = await this.one<{ pending: number; oldest: Date | null }>(`
      SELECT COUNT(*)::int AS pending, MIN(COALESCE(conversation_updated_at, created_at)) AS oldest
      FROM zook_feedback WHERE app_id = 'ai_novel' AND status <> 'done' AND needs_reply
    `);
    return { pendingReplies: row.pending, oldestPendingAt: row.oldest?.toISOString() ?? null };
  }

  async llm() {
    type Row = OpsLlmCounts & { group: string };
    const rows = await this.bounded(this.pool, async client => (await client.query<Row>(`
      SELECT CASE WHEN call_purpose = 'content_safety' THEN 'moderation' ELSE 'business' END AS "group",
             COUNT(*) FILTER (WHERE outcome = 'success')::int AS success,
             COUNT(*) FILTER (WHERE outcome = 'failure')::int AS failure,
             COUNT(*) FILTER (WHERE outcome = 'timeout')::int AS timeout,
             COUNT(*) FILTER (WHERE outcome = 'cancelled')::int AS cancelled,
             percentile_cont(.95) WITHIN GROUP (ORDER BY total_latency_ms)
               FILTER (WHERE outcome = 'success') AS "p95Ms"
      FROM zook_llm_call_observations WHERE occurred_at >= now() - interval '15 minutes'
      GROUP BY 1
    `)).rows);
    const counts = (group: string): OpsLlmCounts => {
      const { success = 0, failure = 0, timeout = 0, cancelled = 0, p95Ms = null } = rows.find(row => row.group === group) ?? {};
      return { success, failure, timeout, cancelled, p95Ms };
    };
    return { windowMinutes: 15, business: counts("business"), moderation: counts("moderation") };
  }

  private one<Row extends QueryResultRow>(sql: string): Promise<Row> {
    return this.bounded(this.pool, async client => (await client.query<Row>(sql)).rows[0]!);
  }

  private async bounded<T>(pool: Pool, work: (client: PoolClient) => Promise<T>): Promise<T> {
    try {
      return await withPostgresCreditClient(() => pool.connect(), AbortSignal.timeout(deadlineMs), async client => {
        await client.query("BEGIN READ ONLY; SET LOCAL statement_timeout = '1000ms'; SET LOCAL lock_timeout = '500ms'");
        try { return await work(client); }
        finally { await client.query("ROLLBACK"); }
      });
    } catch {
      throw new ApplicationError(503, "SYS_DATABASE_UNAVAILABLE", "Operations database probe failed.");
    }
  }
}
