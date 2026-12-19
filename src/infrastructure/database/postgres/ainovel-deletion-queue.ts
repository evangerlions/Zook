import type { QueryResult } from "pg";
import { batchSize, graceMs, type DeletionQueue } from "../../../modules/ai-novel/account-deletion.ts";

export class PostgresDeletionQueue implements DeletionQueue {
  constructor(private readonly query: (sql: string, params: unknown[]) => Promise<QueryResult>) {}

  async schedule(uid: string, _now: Date) {
    await this.query(
      `INSERT INTO zook_ainovel_pending_deletions(user_id, expires_at, next_attempt_at)
       SELECT $1, deadline, deadline FROM (SELECT clock_timestamp() + $2 * interval '1 millisecond' AS deadline) d
       ON CONFLICT (user_id) DO NOTHING`, [uid, graceMs]);
  }

  async cancel(uid: string, _now: Date) {
    const result = await this.query(
      "DELETE FROM zook_ainovel_pending_deletions WHERE user_id=$1 AND expires_at>clock_timestamp()", [uid]);
    return result.rowCount === 1;
  }

  async due(_now: Date) {
    const result = await this.query(
      `SELECT user_id FROM zook_ainovel_pending_deletions WHERE next_attempt_at <= now()
       ORDER BY next_attempt_at, user_id LIMIT $1`, [batchSize]);
    return result.rows.map(row => String(row.user_id));
  }

  async takeExpired(uid: string, _now: Date) {
    const result = await this.query(
      "DELETE FROM zook_ainovel_pending_deletions WHERE user_id=$1 AND next_attempt_at<=now() AND expires_at<=now()", [uid]);
    return result.rowCount === 1;
  }

  async retry(uid: string, _now: Date) {
    await this.query(
      `UPDATE zook_ainovel_pending_deletions SET next_attempt_at=now()+interval '5 minutes'
       WHERE user_id=$1 AND expires_at<=now()`, [uid]);
  }
}
