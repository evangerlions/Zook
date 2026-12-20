import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { setTimeout as pause } from "node:timers/promises";
import { snapshot, fixtureFetcher } from "../support/revenuecat-v2-fixtures.ts";
import { PostgresDatabase } from "../../src/infrastructure/database/postgres/postgres-database.ts";
import { InMemoryKVBackend } from "../../src/infrastructure/kv/kv-manager.ts";
import { graceMs, purgeDueAccounts } from "../../src/modules/ai-novel/account-deletion.ts";
import { createApplication } from "../support/create-test-application.ts";

// Explicit local test cluster only. Never take the application's DATABASE_URL.
const port = Number(process.env.AINOVEL_DELETION_TEST_PGPORT);
test("legacy logout, cross-version recovery, deadline and transactional purge", { skip: !port }, async t => {
  const name = "deletion_test_" + randomUUID().replaceAll("-", "");
  const admin = new Pool({ host: "/tmp", port, database: "postgres" });
  await admin.query("CREATE DATABASE " + name);
  const url = "postgresql:///" + name + "?host=/tmp&port=" + port;
  const sql = new Pool({ connectionString: url });
  const store = "rc_app_ainovel_test";
  const runtime = await createApplication({ appEnvironment: "test", revenueCat: {
    secretApiKey: "fixture-only", webhookAuthorization: "Bearer test", appId: store, projectId: "test",
    fetcher: fixtureFetcher(async () => new Response(JSON.stringify(snapshot())), store),
    now: () => new Date("2026-09-24T00:00:00.000Z"),
  }, queueBackend: "memory", kvBackend: new InMemoryKVBackend(),
    databaseFactory: seed => PostgresDatabase.create(url, seed, { poolMax: 2 }) });
  const { database, services, app, logger } = runtime;
  t.after(async () => {
    await runtime.close();
    await sql.end();
    await admin.query("DROP DATABASE " + name);
    await admin.end();
  });
  const uid = "user_alice", appId = "ai_novel", owner = JSON.stringify(["CN", uid]);
  const authRequest = (version: string, token?: string) => app.handle({
    path: token ? "/api/v1/users/me/delete" : "/api/v1/auth/login", method: "POST",
    headers: { "x-app-id": appId, "x-app-version": version, "x-platform": "android", "x-app-region": "CN",
      ...(token ? { authorization: "Bearer " + token } : {}) },
    ipAddress: "198.51.100.10", body: token ? { appId, confirmation: "DELETE" } :
      { appId, account: "alice@example.com", password: "Password1234", clientType: "app" },
  });
  await services.appRegistryService.ensureMembership(appId, uid);
  // A failed optional identity write must not abort the surrounding login.
  await database.withExclusiveSession(async () => {
    await assert.rejects(database.withOptionalIdentityBinding(async () => {
      await database.updateAppUserStatus(appId, uid, null as never);
    }), { code: "23502" });
    assert.equal((await database.findAppUser(appId, uid))?.status, "ACTIVE");
  });
  const first = await authRequest("1.8.0+1080000");
  assert.equal(first.statusCode, 200);
  const sync = (action: string, body: Record<string, unknown>) =>
    database.cloudSync(owner, { enabled: true, maxBooks: 1 }, action, { opId: randomUUID(), modeVersion: 0, ...body });
  await sync("consent", { agreement: "cloud-v1" });
  await sync("operations", { book: "b", kind: "enroll", generation: 0, content: { title: "test" } });
  const draft = { index: 1, text: "draft retained through cancellation", accepted: false };
  assert.equal((await sync("operations", { kind: "saveChapter", book: "b", generation: 1,
    baseVersion: "0", object: "chapter:1", content: draft })).status, "ok");
  const topic = { topic: "write:b", generation: 1 };
  await sync("operations", { ...topic, kind: "completeTurn", terminal: "one" });
  await sync("operations", { ...topic, kind: "dialogue", turn: "one", content: {
    messages: [{ id: "one", role: "assistant", status: "completed", contentState: "visible", payload: null }],
    parts: [], compactions: [],
  } });
  const status = async () => (await database.findAppUser(appId, uid))?.status;
  const purge = () => purgeDueAccounts(database, logger);
  const before = Date.now();
  const deleted = await authRequest("1.8.0+1080000", (first.body.data as { accessToken: string }).accessToken);
  assert.equal((deleted.body.data as { deleted: boolean }).deleted, true);
  const expiry = (await sql.query("SELECT expires_at FROM zook_ainovel_pending_deletions")).rows[0].expires_at.getTime();
  assert.ok(expiry >= before + graceMs && expiry <= Date.now() + graceMs + 1);
  await purge();
  assert.equal(await status(), "PENDING_DELETION");
  await assert.rejects(sync("status", {}), { code: "APP_MEMBER_DELETED" });
  const restored = await authRequest("1.9.1+1090100");
  assert.equal(restored.statusCode, 200);
  assert.equal((await sql.query("SELECT * FROM zook_ainovel_pending_deletions")).rowCount, 0);
  const page = await sync("changes", { after: "0" });
  assert.equal((page.changes as { data: { content: typeof draft } }[])[1].data.content.text, draft.text);

  const saved = await sync("list", { channel: "dialogues", after: "0" });
  assert.equal((saved.dialogues as { topic: string }[])[0].topic, topic.topic);
  const trashed = await sync("operations", { kind: "delete", book: "b", generation: 1, baseVersion: "2" });
  assert.ok(Number(trashed.expiresAt) > Date.now());
  await sql.query("INSERT INTO sync_storage_usage VALUES ('CN',$1,'b',100,'{}'),('CN','other','b',50,'{}')", [uid]);
  assert.equal((await authRequest("1.9.1+1090100", (restored.body.data as { accessToken: string }).accessToken)).statusCode, 200);
  await sql.query("UPDATE zook_ainovel_pending_deletions SET expires_at=now(), next_attempt_at=now()");
  assert.equal((await authRequest("1.8.0+1080000")).body.code, "APP_MEMBER_DELETED");
  const lock = await sql.connect();
  try {
    await lock.query("BEGIN; LOCK TABLE zook_ainovel_sync_books IN ACCESS EXCLUSIVE MODE");
    await purge();
    assert.equal(await status(), "PENDING_DELETION");
    assert.equal((await sql.query("SELECT * FROM zook_ainovel_pending_deletions WHERE next_attempt_at>now()")).rowCount, 1);
  } finally {
    await lock.query("ROLLBACK");
    lock.release();
  }
  assert.equal((await sql.query("SELECT * FROM zook_ainovel_sync_books")).rowCount, 1);
  await sql.query("UPDATE zook_ainovel_pending_deletions SET next_attempt_at=now()");
  // Stop the worker after clearing financial state, before committing DELETED.
  let signal!: () => void, release!: () => void;
  const ready = new Promise<void>(resolve => { signal = resolve; });
  const resume = new Promise<void>(resolve => { release = resolve; });
  const update = database.updateAppUserStatus.bind(database);
  t.mock.method(database, "updateAppUserStatus", async (...args: Parameters<typeof update>) => {
    if (args[2] === "DELETED") { signal(); await resume; }
    return update(...args);
  });
  const worker = purge();
  await Promise.race([ready, worker.then(() => assert.fail("cleanup did not reach commit"))]);
  const payment = app.handle({
    method: "POST", path: "/api/v1/ai_novel/billing/webhooks/revenuecat",
    headers: { authorization: "Bearer test" },
    body: { api_version: "1.0", event: {
      id: "late-payment", type: "INITIAL_PURCHASE", app_id: store, app_user_id: uid, store: "APP_STORE",
      environment: "SANDBOX", product_id: "plus_monthly", transaction_id: "tx_plus_001",
      event_timestamp_ms: 1790157600000,
    } },
  });
  try {
    const end = Date.now() + 3000;
    while (!(await sql.query(`SELECT pid FROM pg_stat_activity WHERE datname=current_database()
        AND wait_event_type='Lock' AND query LIKE '%zook_app_users%FOR UPDATE%'`)).rowCount) {
      if (Date.now() > end) assert.fail("billing did not wait for the account lock");
      await pause(5);
    }
  } finally { release(); }
  await Promise.all([worker, purge()]);
  assert.equal((await payment).statusCode, 200);
  assert.ok((await sql.query("SELECT account_deleted_at FROM zook_ai_novel_billing_webhook_events WHERE user_id=$1", [uid])).rows[0].account_deleted_at);
  assert.equal((await sql.query("SELECT 1 FROM zook_ai_novel_billing_memberships WHERE user_id=$1 AND active", [uid])).rowCount, 0);
  assert.equal(await status(), "DELETED");
  assert.deepEqual((await sql.query("SELECT uid FROM sync_storage_usage")).rows, [{ uid: "other" }]);
  for (const table of ["pending_deletions", "sync_accounts", "sync_books", "sync_changes",
    "sync_receipts", "sync_dialogues", "sync_turns"]) {
    assert.equal((await sql.query("SELECT * FROM zook_ainovel_" + table)).rowCount, 0);
  }
  await assert.rejects(sync("status", {}), { code: "APP_MEMBER_DELETED" });
  assert.equal((await authRequest("1.9.1+1090100")).body.code, "APP_MEMBER_DELETED");
});
