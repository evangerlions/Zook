import type { PoolClient } from "pg";

// Serialize with edits and restores. Leave just a content-free event for offline devices.
export async function purgeExpiredBooks(db: Pick<PoolClient, "query">) {
  await db.query(`
    WITH owners AS MATERIALIZED (
      SELECT owner FROM zook_ainovel_sync_accounts
      WHERE owner IN (SELECT owner FROM zook_ainovel_sync_books WHERE expires_at <= now())
      ORDER BY owner LIMIT 50 FOR UPDATE SKIP LOCKED
    ), expired AS (
      UPDATE zook_ainovel_sync_books b SET expires_at=NULL
      FROM owners o WHERE o.owner=b.owner AND b.expires_at <= now()
      RETURNING b.owner,b.book,b.generation
    ), erased_turns AS (
      DELETE FROM zook_ainovel_sync_turns c USING expired e
      WHERE c.owner=e.owner AND c.topic='write:'||e.book
    ), erased_dialogues AS (
      DELETE FROM zook_ainovel_sync_dialogues c USING expired e
      WHERE c.owner=e.owner AND c.book=e.book
    ), erased AS (
      DELETE FROM zook_ainovel_sync_changes c USING expired e
      WHERE c.owner=e.owner AND c.book=e.book
    ), advanced AS (
      UPDATE zook_ainovel_sync_accounts a SET seq=a.seq+n.total
      FROM (SELECT owner,count(*) total FROM expired GROUP BY owner) n
      WHERE a.owner=n.owner RETURNING a.owner,a.seq
    )
    INSERT INTO zook_ainovel_sync_changes(owner,book,generation,seq,object_id,op,data)
    SELECT e.owner,e.book,e.generation,
      a.seq+1-row_number() OVER (PARTITION BY e.owner ORDER BY e.book),
      'book',gen_random_uuid()::text,'{"kind":"purge"}'::jsonb
    FROM expired e JOIN advanced a USING(owner)`);
}
