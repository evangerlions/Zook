import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { Pool } from "pg";
import { PostgresOpsHealth, zookAppPoolName, zookRequestLockKey } from "../../src/infrastructure/database/postgres/postgres-ops-health.ts";

const connectionString = process.env.ZOOK_OPS_TEST_DATABASE_URL;
if (!connectionString) throw new Error("Set ZOOK_OPS_TEST_DATABASE_URL to a disposable PostgreSQL database.");

test("PostgreSQL probe reports the Zook request lock when the app pool is exhausted", async () => {
  const pool = new Pool({ connectionString, max: 2, application_name: zookAppPoolName });
  const diagnostics = new Pool({ connectionString, max: 1, application_name: "ops-fixture-diagnostics" });
  const health = new PostgresOpsHealth(pool, diagnostics);
  const holder = await pool.connect(), blocked = await pool.connect();
  await holder.query("BEGIN");
  await holder.query("SELECT pg_advisory_xact_lock($1)", [zookRequestLockKey]);
  const wait = blocked.query("SELECT pg_advisory_xact_lock($1)", [zookRequestLockKey]);
  try {
    for (let attempt = 0; attempt < 40; attempt++) {
      const probe = await diagnostics.query("SELECT COUNT(*)::int AS waiting FROM pg_locks WHERE locktype = 'advisory' AND NOT granted");
      if (probe.rows[0].waiting) break;
      await sleep(25);
    }
    const result = await health.sql();
    assert.equal(result.status, "unavailable");
    assert.equal(result.pool.idle, 0);
    assert.equal(result.blockers?.requestLockWaiters, 1);
    assert.ok(result.blockers!.requestLockOldestIdleMs > 0);
    assert.ok(result.pool.checkoutMs < 2_000);
  } finally {
    await holder.query("ROLLBACK");
    await wait;
    holder.release();
    blocked.release();
    const result = await health.sql();
    await Promise.all([pool.end(), diagnostics.end()]);
    assert.equal(result.status, "ok");
    assert.equal(result.blockers?.requestLockWaiters, 0);
  }
});

test("a held table lock leaves no SQL probe waiters behind", async () => {
  const pool = new Pool({ connectionString, application_name: zookAppPoolName });
  const diagnostics = new Pool({ connectionString });
  const health = new PostgresOpsHealth(pool, diagnostics);
  const holder = await diagnostics.connect();
  try {
    await holder.query("CREATE TABLE zook_feedback (app_id text, status text, needs_reply boolean, conversation_updated_at timestamptz, created_at timestamptz)");
    await holder.query("BEGIN; LOCK TABLE zook_feedback IN ACCESS EXCLUSIVE MODE");
    await assert.rejects(health.feedback(), { statusCode: 503 });
    const { rows } = await holder.query("SELECT count(*)::int AS waiting FROM pg_stat_activity WHERE application_name = $1 AND wait_event_type = 'Lock'", [zookAppPoolName]);
    assert.equal(rows[0].waiting, 0);
  } finally {
    await holder.query("ROLLBACK");
    await holder.query("DROP TABLE IF EXISTS zook_feedback");
    holder.release();
    await Promise.all([pool.end(), diagnostics.end()]);
  }
});

test("feedback sync pages cover recent activity and follow-ups without content or other apps", async () => {
  const pool = new Pool({ connectionString, max: 1 });
  const health = new PostgresOpsHealth(pool, pool);
  try {
    await pool.query(`
      CREATE TEMP TABLE zook_feedback (
        id text, app_id text, status text, needs_reply boolean, conversation_updated_at timestamptz,
        created_at timestamptz, updated_at timestamptz, message text
      );
      CREATE TEMP TABLE zook_feedback_replies (feedback_id text, sender text, created_at timestamptz, message text)
    `);
    assert.deepEqual(await health.feedback(), { pendingReplies: 0, oldestPendingAt: null, items: [], nextCursor: null });
    await pool.query(`
      INSERT INTO zook_feedback VALUES
        ('other', 'other', 'new', true, null, '2030-01-01Z', '2030-01-02Z', 'private'),
        ('followup', 'ai_novel', 'doing', true, '2030-01-04Z', '2030-01-01Z', '2030-01-01Z', 'private'),
        ('closed', 'ai_novel', 'done', true, null, '2030-01-01Z', '2030-01-05Z', 'private');
      INSERT INTO zook_feedback_replies VALUES
        ('followup', 'support', '2030-01-03Z', 'support text'),
        ('followup', 'user', '2030-01-04Z', 'user text');
      INSERT INTO zook_feedback SELECT 'item_' || i, 'ai_novel', 'new', true, null, '2030-01-02Z',
        timestamptz '2030-01-02Z' + (i / 2) * interval '1 microsecond', 'private' FROM generate_series(1, 500) i
    `);
    const page = await health.feedback();
    assert.equal(page.pendingReplies, 501);
    assert.equal(page.oldestPendingAt, "2030-01-02T00:00:00.000Z");
    assert.equal(page.items.length, 500);
    assert.deepEqual(page.items[0], {
      id: "closed", createdAt: "2030-01-01T00:00:00.000Z", updatedAt: "2030-01-05T00:00:00.000Z",
      status: "done", needsReply: false, lastUserMessageAt: "2030-01-01T00:00:00.000Z", lastSupportMessageAt: null,
    });
    assert.deepEqual(page.items[1], {
      id: "followup", createdAt: "2030-01-01T00:00:00.000Z", updatedAt: "2030-01-04T00:00:00.000Z",
      status: "doing", needsReply: true, lastUserMessageAt: "2030-01-04T00:00:00.000Z",
      lastSupportMessageAt: "2030-01-03T00:00:00.000Z",
    });
    assert.ok(page.nextCursor);
    const last = await health.feedback(page.nextCursor);
    assert.equal(last.nextCursor, null);
    assert.equal(last.pendingReplies, 501);
    const ids = new Set([...page.items, ...last.items].map(item => item.id));
    assert.equal(ids.size, 502);
    assert.equal(ids.has("other"), false);
    await assert.rejects(health.feedback("invalid"), { statusCode: 400 });
  } finally {
    await pool.end();
  }
});
