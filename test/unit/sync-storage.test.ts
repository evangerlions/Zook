import test from "node:test";
import assert from "node:assert/strict";
import { createApplication } from "../support/create-test-application.ts";
import {
  countSync,
  health,
} from "../../src/modules/ai-novel/storage/health.ts";
import { usage } from "../../src/modules/ai-novel/storage/measure.ts";
import { parseStorage } from "../../src/modules/ai-novel/storage/report.ts";
test("recycle bin is exclusive and does not dilute active average", () => {
  const row = {
    active: true,
    chapters: 100,
    chat: 60,
    changes: 160,
    fields: 20,
  };
  const current = usage(row);
  assert.equal(current.history, 40);
  assert.equal(current.activeBytes, 220);
  const deleted = usage({ ...row, expires_at: new Date() });
  assert.equal(deleted.trash, 220);
  assert.equal(deleted.activeBytes + deleted.chat + deleted.history, 0);
});
test("bounded regional metrics and exact filters", () => {
  countSync("CN", "error", 90);
  countSync("CN", "conflict", 25);
  countSync("GLOBAL", "ok", 20);
  assert.equal(health("CN").failures, 1);
  assert.equal(health("GLOBAL").requests, 1);
  for (const q of [
    { region: "all" },
    { group: "book", book: "*" },
    { cursor: "bad" },
    { limit: "999" },
  ])
    assert.throws(() => parseStorage(q));
});
test("Admin session required and no data until first snapshot", async () => {
  const auth = { username: "admin", password: "AdminPass123!" };
  const runtime = await createApplication({ adminBasicAuth: auth });
  const path = "/api/v1/admin/apps/ai_novel/cloud-sync/storage";
  const get = (headers = {}, query = {}) =>
    runtime.app.handle({ method: "GET", path, headers, query });
  assert.equal((await get()).statusCode, 401);
  const login = await runtime.app.handle({
    method: "POST",
    path: "/api/v1/admin/auth/login",
    headers: {},
    body: auth,
  });
  const headers = { cookie: login.headers!["Set-Cookie"]! };
  assert.equal((await get(headers, { region: "x" })).statusCode, 400);
  const result = await get(headers);
  assert.equal(result.statusCode, 200);
  assert.equal((result.body as any).data.latest, null);
});
test("regional history shared across filters expires with the ranking cache", async (t) => {
  const { StorageReader } =
    await import("../../src/modules/ai-novel/storage/report.ts");
  let clock = 1000,
    loads = 0;
  t.mock.method(Date, "now", () => clock);
  const reader = new StorageReader({
    query: async (sql: string) => {
      if (sql.includes("sync_storage_daily")) loads++;
      return { rows: [] };
    },
  } as any);
  await Promise.all(
    ["a", "b"].map((uid) => reader.read(parseStorage({ uid }))),
  );
  assert.equal(loads, 1);
  clock += 14999;
  await reader.read(parseStorage({ uid: "c" }));
  assert.equal(loads, 1);
  clock += 2;
  await reader.read(parseStorage({ uid: "c" }));
  assert.equal(loads, 2);
});

test("report query cancellation is retryable but unexpected failures still surface", async () => {
  const { StorageReader } =
    await import("../../src/modules/ai-novel/storage/report.ts");
  let code = "57014";
  const reader = new StorageReader({
    query: async () => {
      throw Object.assign(new Error("query"), { code });
    },
  } as any);
  await assert.rejects(reader.read(parseStorage({})), {
    statusCode: 503,
    code: "SYS_DATABASE_UNAVAILABLE",
  });
  code = "42P01";
  await assert.rejects(reader.read(parseStorage({})), { code });
});
