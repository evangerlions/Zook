import type { ArchiveEntry, ClaimedArchive, ManagedArchiveStore } from "../../../modules/lighttick/github/managed-content-archive.ts";
import type { QueryResult } from "./postgres-lighttick-owner-transaction.ts";

const table = "zook_lighttick_managed_archives";
const fields = 'app_id AS "appId", user_id AS "userId", id::text, source, destination, payload, wrapped_key AS key';

export class PostgresLightTickManagedArchiveStore implements ManagedArchiveStore {
  constructor(private readonly query: (sql: string, values: unknown[]) => Promise<QueryResult>) {}

  async save(entry: ArchiveEntry) {
    const { rows } = await this.query(`INSERT INTO ${table} (app_id,user_id,id,source,destination,payload,wrapped_key)
      VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (app_id,user_id,destination,source)
      DO UPDATE SET source=EXCLUDED.source RETURNING ${fields}`,
      [entry.appId, entry.userId, entry.id, entry.source, entry.destination, entry.payload, JSON.stringify(entry.key)]);
    return rows[0] as unknown as ArchiveEntry;
  }

  async claim(destination: string, now: string, lease: string, leaseUntil: string, limit: number) {
    const { rows } = await this.query(`WITH due AS (
      SELECT app_id,user_id,id FROM ${table}
      WHERE destination=$1 AND payload IS NOT NULL AND due_at<=$2 AND (lease_until IS NULL OR lease_until<=$2)
      ORDER BY due_at, id LIMIT $5 FOR UPDATE SKIP LOCKED
    )
    UPDATE ${table} a SET lease=$3, lease_until=$4, attempts=a.attempts+1 FROM due
    WHERE (a.app_id,a.user_id,a.id)=(due.app_id,due.user_id,due.id)
    RETURNING a.app_id AS "appId", a.user_id AS "userId", a.id::text, a.destination, a.payload, a.attempts, a.lease::text`,
      [destination, now, lease, leaseUntil, limit]);
    return rows as unknown as ClaimedArchive[];
  }

  async delivered(entry: Pick<ArchiveEntry, "appId" | "userId" | "id">) {
    await this.query(`UPDATE ${table} SET payload=NULL,lease=NULL,lease_until=NULL
      WHERE app_id=$1 AND user_id=$2 AND id=$3 AND payload IS NOT NULL`,
    [entry.appId, entry.userId, entry.id]);
  }

  async defer(entry: ClaimedArchive, due: string) {
    await this.query(`UPDATE ${table} SET due_at=$5,lease=NULL,lease_until=NULL
      WHERE app_id=$1 AND user_id=$2 AND id=$3 AND lease=$4`,
    [entry.appId, entry.userId, entry.id, entry.lease, due]);
  }
}
