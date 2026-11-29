import test from "node:test";
import assert from "node:assert/strict";
import { Pool } from "pg";
import { createApplication } from "../support/create-test-application.ts";
import { runPostgresMigrations } from "../../src/infrastructure/database/postgres/migrate.ts";
import { buildDefaultSeed } from "../../src/infrastructure/database/prisma/default-seed.ts";
import { PostgresLightTickRepository } from "../../src/infrastructure/database/postgres/postgres-lighttick-repository.ts";

const dsn = process.env.LIGHTTICK_TEST_DATABASE_URL;
if (!dsn || !["127.0.0.1", "localhost"].includes(new URL(dsn).hostname) ||
  !new URL(dsn).pathname.startsWith("/grow_web_u1_")) throw Error("A disposable local LightTick test database is required.");

test("goal list pages are stable, preserve PostgreSQL precision, and are scoped to the owner", async () => {
  await runPostgresMigrations({ connectionString: dsn, log: () => {} });
  const pool = new Pool({ connectionString: dsn });
  try {
    const alice = "user_alice", bob = "user_bob";
    const seed = buildDefaultSeed(undefined, { includeLightTick: true });
    for (const userId of [alice, bob]) {
      seed.appUsers.push({ id: "goal-pages-" + userId, appId: "lighttick", userId, status: "ACTIVE",
        accountRegion: "UNKNOWN", joinedAt: new Date().toISOString() });
    }
    const app = await createApplication({ seed, lighttickEnabled: true, lighttickRepository: new PostgresLightTickRepository(pool) });
    const call = (query: { limit?: string; cursor?: string } = {}, user = alice) =>
      app.app.handle({
        path: "/api/v1/lighttick/goals", method: "GET", query,
        headers: { "x-app-id": "lighttick", authorization: "Bearer " + app.services.tokenService.issueAccessToken(user, "lighttick") },
      });
    const list = async (query?: Parameters<typeof call>[0], user?: string) => {
      const response = await call(query, user);
      assert.equal(response.statusCode, 200, JSON.stringify(response.body));
      return (response.body as { data: { items: { id: string }[]; next_cursor: string | null } }).data;
    };
    const newer = "2026-11-29T03:20:00.123457Z", older = "2026-11-29T03:20:00.123456Z";
    const insert = async (id: string, user: string, createdAt: string) => {
      await pool.query(`INSERT INTO zook_lighttick_goals (id, app_id, user_id, title, status, created_at, updated_at)
        VALUES ($1, 'lighttick', $2, $1, 'draft', $3, $3)`, [id, user, createdAt]);
    };
    await insert("goal_older_a", alice, older);
    await insert("goal_older_b", alice, older);
    await insert("goal_newest", alice, newer);
    await insert("goal_other_user", bob, newer);

    const first = await list({ limit: "1" });
    assert.deepEqual(first.items.map(goal => goal.id), ["goal_newest"]);
    assert.ok(first.next_cursor);
    await pool.query("UPDATE zook_lighttick_goals SET updated_at = $1 WHERE id = 'goal_older_a'", ["2026-11-29T03:20:01Z"]);
    const second = await list({ limit: "1", cursor: first.next_cursor });
    assert.deepEqual(second.items.map(goal => goal.id), ["goal_older_b"]);
    assert.ok(second.next_cursor);
    const last = await list({ limit: "1", cursor: second.next_cursor });
    assert.deepEqual(last.items.map(goal => goal.id), ["goal_older_a"]);
    assert.equal(last.next_cursor, null);
    const cursorOnly = await list({ cursor: first.next_cursor });
    assert.deepEqual(cursorOnly.items.map(goal => goal.id), ["goal_older_b", "goal_older_a"]);
    assert.equal(cursorOnly.next_cursor, null);

    const legacy = await list();
    assert.deepEqual(legacy.items.map(goal => goal.id), ["goal_older_a", "goal_newest", "goal_older_b"]);
    assert.equal(legacy.next_cursor, null);
    assert.deepEqual((await list({ limit: "100" }, bob)).items.map(goal => goal.id), ["goal_other_user"]);
    assert.equal((await call({ cursor: first.next_cursor }, bob)).statusCode, 400);
    for (const query of [{ cursor: "" }, { cursor: "invalid" }, { limit: "0" }, { limit: "101" }, { limit: "1.5" }]) {
      assert.equal((await call(query)).statusCode, 400);
    }
  } finally {
    await pool.end();
  }
});
