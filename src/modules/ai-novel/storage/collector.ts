import { Pool, type PoolClient } from "pg";
import { setTimeout as pause } from "node:timers/promises";
import { agreement, policy } from "../sync/protocol.ts";
import {
  add,
  empty,
  measure,
  Summary,
  usage,
  type Account,
} from "./measure.ts";
import type { StructuredLogger } from "../../../infrastructure/logging/pino-logger.module.ts";

export function storagePool(connectionString: string) {
  const pool = new Pool({
    connectionString,
    max: 1,
    application_name: "sync-storage",
    statement_timeout: 2000,
    lock_timeout: 100,
    idle_in_transaction_session_timeout: 3000,
    connectionTimeoutMillis: 500,
    idleTimeoutMillis: 5000,
  });
  pool.on("error", () => console.warn("sync.storage.disconnected"));
  return pool;
}
const tables = [
  "accounts",
  "books",
  "changes",
  "receipts",
  "dialogues",
  "turns",
];
const regions = ["CN", "GLOBAL", "UNKNOWN"];
async function guard(c: PoolClient) {
  const {
    rows: [load],
  } = await c.query(`SELECT count(*) FILTER(WHERE state='active') active,
 count(*) FILTER(WHERE wait_event_type='Lock') waiting,
 count(*) connections,current_setting('max_connections')::int capacity
 FROM pg_stat_activity WHERE backend_type='client backend'`);
  if (
    +load.waiting ||
    +load.active >= 8 ||
    +load.connections >= load.capacity * 0.75
  )
    throw new Error("busy");
}

async function refresh(
  c: PoolClient,
  owner: string,
  region: string,
  uid: string,
  signature: string,
  tier: string,
  local: boolean,
  accepted: boolean,
) {
  const { rows } = await c.query(measure, [owner]);
  if (rows.length > 2000) throw new Error("oversize");
  const account: Account = {
    ...empty(),
    signature,
    tier,
    local,
    accepted,
    standalone: 0,
  };
  const items = [];
  for (const row of rows) {
    const u = usage(row);
    add(account, u);
    if (!row.book) {
      account.standalone = u.bytes;
      continue;
    }
    if (u.active || u.deleted)
      items.push({
        book: row.book,
        bytes: u.bytes,
        details: { ...u, expires: row.expires_at },
      });
  }
  // Only protect publication, never the expensive measurement. If the owner
  // was deleted since the snapshot, PostgreSQL aborts this repeatable-read transaction.
  const ownerLock = await c.query(
    "SELECT owner FROM zook_ainovel_sync_accounts WHERE owner=$1 FOR KEY SHARE", [owner],
  );
  if (!ownerLock.rowCount) return;
  items.push({ book: "", bytes: account.bytes, details: account });
  await c.query(
    `DELETE FROM sync_storage_usage WHERE region=$1 AND uid=$2 AND NOT(book=ANY($3::text[]))`,
    [region, uid, items.map((i) => i.book)],
  );
  await c.query(
    `INSERT INTO sync_storage_usage(region,uid,book,bytes,details)
 SELECT $1,$2,book,bytes,details FROM jsonb_to_recordset($3) AS x(book text,bytes bigint,details jsonb)
 ON CONFLICT(region,uid,book) DO UPDATE SET bytes=excluded.bytes,details=excluded.details
 WHERE sync_storage_usage.details IS DISTINCT FROM excluded.details`,
    [region, uid, JSON.stringify(items)],
  );
}
async function updateAccounts(c: PoolClient) {
  const skipped: Record<string, number> = { CN: 0, GLOBAL: 0, UNKNOWN: 0 };
  let after = "",
    updated = 0;
  for (;;) {
    await guard(c);

    const { rows } = await c.query(
      `WITH batch AS MATERIALIZED (
    SELECT owner,seq,local_only,agreement,owner::jsonb->>0 region,owner::jsonb->>1 uid
    FROM zook_ainovel_sync_accounts WHERE owner>$1 ORDER BY owner LIMIT 16)
    SELECT a.*,u.details->>'signature' previous,

     CASE WHEN m.active AND (m.expires_at IS NULL OR m.expires_at>now()) AND m.tier IN ('plus','pro','max')
        THEN m.tier ELSE 'free' END tier
    FROM batch a LEFT JOIN sync_storage_usage u ON u.region=a.region AND u.uid=a.uid AND u.book=''
    LEFT JOIN zook_ai_novel_billing_memberships m ON m.user_id=a.uid AND m.app_id='ai_novel' AND m.environment='production'
    ORDER BY a.owner`,
      [after],
    );

    for (const a of rows) {
      after = a.owner;
      if (!regions.includes(a.region) || !a.uid) continue;
      if (!a.previous && a.seq === "0" && !a.agreement && !a.local_only)
        continue;
      try {
        await c.query("BEGIN ISOLATION LEVEL REPEATABLE READ");
        const head = await c.query(
          `SELECT seq,local_only,agreement,
        (SELECT max(seq) FROM zook_ainovel_sync_dialogues WHERE owner=$1) dialogue
        FROM zook_ainovel_sync_accounts WHERE owner=$1`,
          [a.owner],
        );
        if (!head.rowCount) {
          await c.query("ROLLBACK");
          continue;
        }
        Object.assign(a, head.rows[0]);
        const signature = JSON.stringify([
          a.seq,
          a.dialogue,
          a.local_only,
          a.agreement === agreement,
          a.tier,
        ]);
        if (signature === a.previous) {
          await c.query("COMMIT");
          continue;
        }
        await refresh(
          c,
          a.owner,
          a.region,
          a.uid,
          signature,
          a.tier,
          a.local_only,
          a.agreement === agreement,
        );
        await c.query("COMMIT");
        updated++;
      } catch (error) {
        await c.query("ROLLBACK");
        const code = (error as { code?: string }).code;
        if (
          code !== "57014" &&
          code !== "55P03" &&
          code !== "40001" &&
          !(error instanceof Error && error.message === "oversize")
        )
          throw error;
        skipped[a.region]++;
        console.warn(
          JSON.stringify({
            event: "sync.storage.skipped",
            region: a.region,
            uid: a.uid,
            reason: code ?? "oversize",
          }),
        );
      }
      await pause(50);
      await guard(c);
    }
    if (rows.length < 16) return { updated, skipped };
    await pause(50);
  }
}
async function aggregate(
  c: PoolClient,
  region: string,
  limits: Record<string, number>,
) {
  const s = new Summary();
  let uid = "",
    book = "";
  for (;;) {
    await guard(c);
    const { rows } = await c.query(
      `SELECT uid,book,details FROM sync_storage_usage
      WHERE region=$1 AND (uid,book)>($2,$3) ORDER BY uid,book LIMIT 128`,
      [region, uid, book],
    );
    const owners = [
      ...new Set<string>(rows.map((r) => JSON.stringify([region, r.uid]))),
    ];
    const live = new Set(
      (
        await c.query(
          "SELECT owner FROM zook_ainovel_sync_accounts WHERE owner=ANY($1::text[])",
          [owners],
        )
      ).rows.map((r) => r.owner),
    );
    const removed = new Set<string>();
    for (const r of rows) {
      uid = r.uid;
      book = r.book;
      if (!live.has(JSON.stringify([region, uid]))) {
        removed.add(uid);
        continue;
      }
      if (book) s.book(r.details, Date.now());
      else s.include(r.details, limits);
    }
    if (removed.size)
      await c.query(
        "DELETE FROM sync_storage_usage WHERE region=$1 AND uid=ANY($2::text[])",
        [region, [...removed]],
      );
    if (rows.length < 128) return s.report();
    await pause(50);
  }
}
export async function collect(pool: Pool) {
  const c = await pool.connect();
  const start = Date.now();
  try {
    if (
      !(
        await c.query(
          "SELECT pg_try_advisory_lock(hashtext(current_schema()),1874702) acquired",
        )
      ).rows[0].acquired
    )
      return;
    await c.query(
      "SET work_mem='2MB'; SET max_parallel_workers_per_gather=0; SET jit=off",
    );
    const { updated, skipped } = await updateAccounts(c);
    const raw = (
      await c.query(
        "SELECT config_value FROM zook_app_configs WHERE app_id='ai_novel' AND config_key='ai_novel.cloud_sync' LIMIT 1",
      )
    ).rows[0]?.config_value;
    const limits = Object.fromEntries(
      ["free", "plus", "pro", "max"].map((t) => [t, policy(raw, t).maxBooks]),
    );
    const reports = [];
    for (const region of regions)
      reports.push({ region, ...(await aggregate(c, region, limits)) });
    const sizes = (
      await c.query(
        `SELECT name,pg_table_size(name::regclass)::float8 AS data,
    pg_indexes_size(name::regclass)::float8 AS indexes FROM unnest($1::text[]) name`,
        [tables.map((t) => "zook_ainovel_sync_" + t)],
      )
    ).rows;
    const overhead = Number(
      (
        await c.query(
          "SELECT pg_total_relation_size('sync_storage_usage')+pg_total_relation_size('sync_storage_daily') n",
        )
      ).rows[0].n,
    );
    const at = new Date().toISOString(),
      duration = Date.now() - start;
    await c.query("BEGIN");
    for (const r of reports) {
      await c.query(
        `INSERT INTO sync_storage_daily VALUES($1,$2,$3)
       ON CONFLICT(region,day) DO UPDATE SET report=excluded.report`,
        [
          r.region,
          at.slice(0, 10),
          {
            ...r,
            skipped: skipped[r.region],
            at,
            duration,
            updated,
            sizes,
            overhead,
            limits,
            enabled: policy(raw, "free").enabled,
          },
        ],
      );
    }
    // Yesterday's point needs four counters, not another full drill-down.
    await c.query(
      `UPDATE sync_storage_daily SET report=jsonb_build_object(
      'at',report->'at','skipped',report->'skipped','users',report->'users',
      'total',jsonb_build_object('active',report#>'{total,active}','bytes',report#>'{total,bytes}'),
      'physical',(SELECT sum((v->>'data')::bigint+(v->>'indexes')::bigint)
        FROM jsonb_array_elements(report->'sizes') v))
      WHERE day<$1::date AND report ? 'sizes'`,
      [at.slice(0, 10)],
    );
    await c.query("DELETE FROM sync_storage_daily WHERE day<$1::date-364", [
      at.slice(0, 10),
    ]);
    await c.query("COMMIT");
    return { duration, updated, overhead, skipped };
  } finally {
    c.release(true);
  } // Discard session settings, transaction and advisory lock even on timeout.
}
export function startStorageWorker(url: string, logger: StructuredLogger) {
  const pool = storagePool(url);
  async function run() {
    let delay = 3600000;
    try {
      logger.info("sync.storage.start");
      const result = await collect(pool);
      if (result) logger.info("sync.storage.published", result);
    } catch (error) {
      delay = 300000;
      logger.warn("sync.storage.deferred", {
        reason:
          error instanceof Error && error.message === "busy"
            ? "busy"
            : "collection_failed",
        retryMs: delay,
      });
    } finally {
      setTimeout(run, delay).unref();
    }
  }
  setTimeout(run, 30000).unref();
}
