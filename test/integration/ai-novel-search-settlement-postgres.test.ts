import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { Pool, type PoolClient } from "pg";
import { PostgresAiNovelCreditsStore } from "../../src/infrastructure/database/postgres/postgres-ai-novel-credits.ts";
import { AiNovelCreditsService } from "../../src/modules/ai-novel/credits/ai-novel-credits.service.ts";
import { searchCreditFixture, searchContext, searchInput, searchRow } from "../support/search-credit-fixture.ts";
import { applyBillingEnvironmentFixture } from "./support/ainovel-billing-fixture.ts";

const databaseUrl = process.env.AINOVEL_CREDITS_TEST_DATABASE_URL?.trim();

async function waitForRowWaiter(blocker: PoolClient) {
  const deadline = Date.now() + 500;
  do {
    const { rows } = await blocker.query<{ waiting: boolean }>(`
      SELECT EXISTS (
        SELECT 1 FROM pg_stat_activity WHERE pg_backend_pid() = ANY(pg_blocking_pids(pid))
      ) AS waiting
    `);
    if (rows[0].waiting) return;
    await delay(10);
  } while (Date.now() < deadline);
  assert.fail("The settlement never reached the row lock");
}

test("web search settlement frees PostgreSQL capacity at its deadline", { skip: !databaseUrl, timeout: 10_000 }, async t => {
  const schema = `search_settlement_${randomBytes(8).toString("hex")}`;
  const pool = new Pool({ connectionString: databaseUrl, options: `-c search_path=${schema}`, max: 2, connectionTimeoutMillis: 2000 });
  try {
    await pool.query(`CREATE SCHEMA "${schema}"`);
    const setup = await pool.connect();
    try {
      const migrations = new URL("../../src/infrastructure/database/postgres/migrations/", import.meta.url);
      for (const file of ["072_ai_novel_credits.sql", "075_ai_novel_usage_reporting.sql"]) {
        await setup.query(await readFile(new URL(file, migrations), "utf8"));
      }
      await applyBillingEnvironmentFixture(setup);
    } finally {
      setup.release();
    }

    const store = new PostgresAiNovelCreditsStore(() => pool.connect());
    const credits = new AiNovelCreditsService(store, async () => "free");
    for (const contention of ["pool", "row"] as const) {
      await t.test(contention, async () => {
        const fixture = await searchCreditFixture();
        const input = { ...searchInput, toolCallId: contention };
        const ctx = { ...searchContext, userId: contention, requestId: contention };
        await credits.balance(ctx.userId);
        fixture.config.totalTimeoutMs = 1000;
        fixture.credits.checkFixedCharge = credits.checkFixedCharge.bind(credits);
        let settlement: ReturnType<AiNovelCreditsService["settleFixedCharge"]> | undefined;
        fixture.credits.settleFixedCharge = (...args) => {
          settlement = credits.settleFixedCharge(...args);
          return settlement;
        };

        let blocker: PoolClient | undefined;
        let second: PoolClient | undefined;
        let upstreamReady!: () => void;
        const ready = new Promise<void>(resolve => { upstreamReady = resolve; });
        fixture.upstream.fetch = async () => {
          blocker = await pool.connect();
          if (contention === "pool") second = await pool.connect();
          else {
            await blocker.query("BEGIN");
            await blocker.query("SELECT payload FROM zook_ai_novel_credit_accounts WHERE user_id=$1 FOR UPDATE", [ctx.userId]);
          }
          upstreamReady();
          return Response.json({ results: [searchRow] });
        };
        const response = fixture.service.execute(input, ctx);
        try {
          await Promise.race([ready, response.then(() => assert.fail("Search returned before the supplier responded"))]);
          if (contention === "row") await waitForRowWaiter(blocker!);
          const result = await response;
          assert.equal(result.status, "completed");
          assert.equal(result.results.length, 1);
          assert.ok(settlement);
          await assert.rejects(settlement);
          second?.release();
          second = undefined;
          // Keep one client occupied while proving the other slot can serve a new request.
          assert.equal((await pool.query("SELECT 1 AS ready")).rows[0].ready, 1);
        } finally {
          second?.release();
          if (blocker) {
            try { if (contention === "row") await blocker.query("ROLLBACK"); }
            finally { blocker.release(); }
          }
          await response;
        }
        assert.equal((await credits.balance(ctx.userId)).remainingPoints, 200);
      });
    }
  } finally {
    try { await pool.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`); }
    finally { await pool.end(); }
  }
});
