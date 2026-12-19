import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { Pool } from "pg";
import {
  storagePool,
  collect,
} from "../../src/modules/ai-novel/storage/collector.ts";
import {
  parseStorage,
  StorageReader,
} from "../../src/modules/ai-novel/storage/report.ts";
test("isolated bounded storage reporting, changes, deletes, retention and timeouts", async t => {
  const db = new Pool({ host: "/tmp", database: "postgres", max: 1 });
  const schema = "storage_" + randomUUID().replaceAll("-", "");
  const url =
    "postgresql:///postgres?host=/tmp&options=-csearch_path%3D" + schema;
  const pool = storagePool(url);
  let admin = new StorageReader(storagePool(url));
  try {
    await db.query("CREATE SCHEMA " + schema + "; SET search_path=" + schema);
    for (const name of ["180_ainovel_cloud_sync", "181_sync_storage"])
      await db.query(
        await readFile(
          "src/infrastructure/database/postgres/migrations/" + name + ".sql",
          "utf8",
        ),
      );
    await db.query(`CREATE TABLE zook_app_configs(app_id text,config_key text,config_value text);
 CREATE TABLE zook_ai_novel_billing_memberships(app_id text,user_id text,environment text,tier text,active boolean,expires_at timestamptz);
 INSERT INTO zook_ainovel_sync_accounts(owner,seq) SELECT '["CN","u'||g||'"]',2 FROM generate_series(1,27) g;
 INSERT INTO zook_ainovel_sync_accounts(owner,seq) VALUES('["GLOBAL","u1"]',2);
 INSERT INTO zook_ainovel_sync_books(owner,book) SELECT owner,'book1' FROM zook_ainovel_sync_accounts;
 INSERT INTO zook_ainovel_sync_changes SELECT owner,g,book,1,'chapter:1',g::text,'{"kind":"saveChapter","content":{"text":"secret manuscript"}}'::jsonb FROM zook_ainovel_sync_books CROSS JOIN generate_series(1,2) g;
 INSERT INTO zook_ainovel_sync_dialogues(owner,topic,generation,turn,snapshot) VALUES('["CN","u1"]','kick',1,'one','{"private":true}');
 INSERT INTO sync_storage_daily VALUES('CN',current_date-400,'{}')`);
    assert.equal(
      (await pool.query("show statement_timeout")).rows[0].statement_timeout,
      "2s",
    );
    assert.equal(
      (await pool.query("show lock_timeout")).rows[0].lock_timeout,
      "100ms",
    );
    assert.equal((await collect(pool))?.updated, 28);
    assert.equal((await collect(pool))?.updated, 0);
    const r = (await admin.read(parseStorage({}))) as any;
    assert.equal(r.latest.users, 27);
    assert.equal(r.trend.length, 1);
    assert.equal(r.latest.total.active, 27);
    assert.equal(r.latest.total.history, r.latest.total.chapters);
    assert.equal(r.latest.total.bytes - r.latest.total.activeBytes, 17);
    assert.equal(r.rows.length, 25);
    assert.ok(!JSON.stringify(r).includes("secret manuscript"));
    const rest = (await admin.read(parseStorage({ cursor: r.next }))) as any;
    assert.equal(new Set([...r.rows, ...rest.rows].map((v) => v.uid)).size, 27);
    await db.query("BEGIN; LOCK sync_storage_usage IN ACCESS EXCLUSIVE MODE");
    const locked = parseStorage({ uid: "u1" });
    try {
      await assert.rejects(admin.read(locked), {
        statusCode: 503,
        code: "SYS_DATABASE_UNAVAILABLE",
      });
    } finally {
      await db.query("ROLLBACK");
    }
    assert.equal(((await admin.read(locked)) as any).rows.length, 1);
    const global = (await admin.read(
      parseStorage({ region: "GLOBAL", group: "book", book: "book1" }),
    )) as any;
    assert.equal(global.rows.length, 1);
    await db.query(`UPDATE zook_ainovel_sync_books SET active=false,expires_at=now()-interval '1 hour' WHERE owner='["CN","u1"]';
 UPDATE zook_ainovel_sync_accounts SET seq=3 WHERE owner='["CN","u1"]';
 DELETE FROM zook_ainovel_sync_accounts WHERE owner='["CN","u2"]'`);
    assert.equal((await collect(pool))?.updated, 1);
    await admin.close();
    admin = new StorageReader(storagePool(url));
    const next = (await admin.read(
      parseStorage({ group: "book", uid: "u1" }),
    )) as any;
    assert.equal(next.latest.overdue, 1);
    assert.equal(next.latest.total.active, 25);
    assert.equal(next.rows[0].details.trash, next.rows[0].details.bytes);
    await db.query(
      "BEGIN;LOCK zook_ainovel_sync_accounts IN ACCESS EXCLUSIVE MODE",
    );
    await assert.rejects(collect(pool), /lock timeout|busy/);
    await db.query("ROLLBACK");
    assert.equal((await collect(pool))?.updated, 0);
    await db.query(`INSERT INTO zook_ainovel_sync_books(owner,book) SELECT '["CN","u1"]','b'||g FROM generate_series(1,2001) g;
 UPDATE zook_ainovel_sync_accounts SET seq=seq+1 WHERE owner IN ('["CN","u1"]','["CN","u3"]')`);
    await db.query(
      "UPDATE sync_storage_daily SET day=current_date-1, report=jsonb_set(report,'{at}',to_jsonb((current_date-1)::text||'T01:00:00.000Z'))",
    );
    const partial = await collect(pool);
    assert.equal(partial?.updated, 1);
    assert.equal(partial?.skipped.CN, 1);
    assert.equal(partial?.skipped.GLOBAL, 0);
    await admin.close();
    admin = new StorageReader(storagePool(url));
    const history = (await admin.read(parseStorage({}))) as any;
    assert.equal(history.trend.length, 2);
    assert.ok(history.trend[0].physical > 0);
    assert.equal(history.latest.skipped, 1);
    // Commit deletion on a second connection immediately after the first measurement.
    const owner = JSON.stringify(["GLOBAL", "deleted-during-measure"]);
    await db.query("INSERT INTO zook_ainovel_sync_accounts(owner,seq) VALUES($1,1)", [owner]);
    const client = await pool.connect();
    const query = client.query.bind(client);
    let raced = false;
    const hook = t.mock.method(client, "query", async (sql: string, values?: unknown[]) => {
      const result = await query(sql, values);
      if (sql.includes("WITH revisions AS") && values?.[0] === owner) {
        await db.query("DELETE FROM zook_ainovel_sync_accounts WHERE owner=$1", [owner]);
        raced = true;
      }
      return result;
    });
    client.release();
    const result = await collect(pool);
    hook.mock.restore();
    assert.ok(raced);
    assert.equal(result?.skipped.GLOBAL, 1);
    assert.equal((await db.query("SELECT * FROM sync_storage_usage WHERE uid='deleted-during-measure'")).rowCount, 0);

  } finally {
    await admin.close();
    await pool.end();
    await db.query("ROLLBACK");
    await db.query("DROP SCHEMA IF EXISTS " + schema + " CASCADE");
    await db.end();
  }
});
