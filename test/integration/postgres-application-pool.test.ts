import assert from "node:assert/strict";
import { randomInt } from "node:crypto";
import test from "node:test";
import { PostgresApplicationPool } from "../../src/infrastructure/database/postgres/postgres-application-pool.ts";

const connectionString = process.env.ZOOK_POOL_TEST_DATABASE_URL?.trim();

test("a full application pool rejects checkout and query requests after five seconds, then recovers", {
  skip: !connectionString, timeout: 12_000,
}, async () => {
  const pool = new PostgresApplicationPool({ connectionString, max: 1 });
  const client = await pool.connect();
  try {
    const failure = { statusCode: 503, code: "SYS_DATABASE_UNAVAILABLE", details: { reason: "connection_timeout" } };
    assert.equal(pool.options.connectionTimeoutMillis, 5_000);
    await Promise.all([
      assert.rejects(pool.connect(), failure),
      assert.rejects(pool.query("SELECT 1"), failure),
    ]);
    assert.equal(pool.waitingCount, 0);
  } finally {
    client.release();
    try { assert.equal((await pool.query("SELECT 1 AS ready")).rows[0].ready, 1); }
    finally { await pool.end(); }
  }
});

test("an idle transaction releases its lock and pool slot before the waiting handler finishes", {
  skip: !connectionString, timeout: 12_000,
}, async () => {
  const pool = new PostgresApplicationPool({ connectionString, max: 1 });
  const started = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  const lockKey = randomInt(2 ** 31);
  let handlerFinished = false;
  const pending = pool.withRequestClient(async client => {
    const timeout = await client.query("SHOW idle_in_transaction_session_timeout");
    assert.equal(timeout.rows[0].idle_in_transaction_session_timeout, "30s");
    await client.query("BEGIN");
    // Accelerate just this transaction to exercise PostgreSQL's real disconnect.
    await client.query("SET LOCAL idle_in_transaction_session_timeout = '200ms'");
    await client.query("SELECT pg_advisory_xact_lock($1)", [lockKey]);
    started.resolve();
    await finish.promise;
    await client.query("COMMIT");
  }).finally(() => { handlerFinished = true; });
  const failed = assert.rejects(pending, {
    statusCode: 503, code: "SYS_DATABASE_UNAVAILABLE", details: { reason: "connection_closed" },
  });
  try {
    await Promise.race([started.promise, pending]);
    const probe = await pool.query("SELECT pg_try_advisory_xact_lock($1) AS ready", [lockKey]);
    assert.equal(probe.rows[0].ready, true);
    assert.equal(handlerFinished, false);
    assert.equal(pool.totalCount, 1);
  } finally {
    finish.resolve();
    try { await failed; }
    finally { await pool.end(); }
  }
});

test("PostgreSQL can close a directly checked-out client without crashing the application", {
  skip: !connectionString, timeout: 12_000,
}, async () => {
  const pool = new PostgresApplicationPool({ connectionString, max: 1 });
  const client = await pool.connect();
  try {
    const closed = new Promise<void>(resolve => client.once("end", resolve));
    await client.query("BEGIN");
    await client.query("SET LOCAL idle_in_transaction_session_timeout = '200ms'");
    await closed;
  } finally {
    client.release();
    try { assert.equal((await pool.query("SELECT 1 AS ready")).rows[0].ready, 1); }
    finally { await pool.end(); }
  }
});
