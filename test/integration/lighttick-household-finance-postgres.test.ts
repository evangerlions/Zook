import assert from "node:assert/strict";
import test from "node:test";
import { Pool } from "pg";
import { runPostgresMigrations } from "../../src/infrastructure/database/postgres/migrate.ts";
import { PostgresDatabase } from "../../src/infrastructure/database/postgres/postgres-database.ts";
import { InMemoryKVBackend } from "../../src/infrastructure/kv/kv-manager.ts";
import type { PortfolioWork, SavedPortfolio } from "../../src/modules/lighttick/investments/portfolio/portfolio.types.ts";
import { ALICE, BOB, JANUARY_START, householdFixture, ok } from "../support/lighttick-household-finance-fixture.ts";

const dsn = process.env.LIGHTTICK_HOUSEHOLD_FINANCE_TEST_DATABASE_URL;
const url = dsn ? new URL(dsn) : undefined;
if (!url || url.hostname !== "127.0.0.1" || !url.port || url.port === "5432"
  || url.username !== "lighttick_household_test" || url.pathname !== "/lighttick_household_test") {
  throw new Error("Run via test/support/run-lighttick-household-finance-postgres.sh with a disposable cluster.");
}

test("PostgreSQL keeps household writes and receipts atomic, and account deletion only purges the caller", { timeout: 35_000 }, async t => {
  let database: PostgresDatabase | undefined;
  const reader = new Pool({ connectionString: dsn });
  try {
    await runPostgresMigrations({ connectionString: dsn, log: () => {} });
    const fixture = await householdFixture({
      kvBackend: new InMemoryKVBackend(),
      databaseFactory: async seed => {
        database = await PostgresDatabase.create(dsn!, seed);
        return database;
      },
    });
    await fixture.setScope("full");
    const repository = fixture.runtime.services.lighttickRepository;
    const accountData = { kind: "asset", name: "Alice synthetic funds" };
    const accountKey = "household-pg-account";
    const [first, replay] = await Promise.all([
      fixture.command(ALICE, 0, "account", accountData, accountKey),
      fixture.command(ALICE, 0, "account", accountData, accountKey),
    ]);
    const account = ok(first);
    assert.deepEqual(ok(replay), account);
    assert.equal(account.revision, 1);

    const basis = { account_id: account.id, date: JANUARY_START, balance: "100", available: "100" };
    assert.equal(ok(await fixture.command(ALICE, 1, "balance", basis, "household-pg-balance")).revision, 2);
    const rollbackKey = "household-pg-crash-before-commit";
    const saveOperation = repository.saveOperation;
    repository.saveOperation = async row => {
      const saved = await saveOperation.call(repository, row);
      if (row.operationId === rollbackKey) throw new Error("Synthetic failure before commit");
      return saved;
    };
    try {
      const before = ok(await fixture.exportData()).workspace;
      assert.equal((await fixture.command(ALICE, 2, "balance", { ...basis, balance: "110" }, rollbackKey)).statusCode, 500);
      assert.deepEqual(ok(await fixture.exportData()).workspace, before);
      assert.equal(await repository.getOperation({ appId: "lighttick", userId: ALICE }, rollbackKey), undefined);
    } finally {
      repository.saveOperation = saveOperation;
    }
    const principal = ok(await fixture.command(ALICE, 2, "goal", {
      name: "First goal", amount: "100", due_date: "2026-01-10",
    }, "household-pg-goal-1"));
    const alternate = ok(await fixture.command(ALICE, 3, "goal", {
      name: "Second goal", amount: "100", due_date: "2026-01-12",
    }, "household-pg-goal-2"));

    const allocations = [principal.id, alternate.id].map((goal_id, index) => ({
      data: { account_id: account.id, goal_id, amount: "75" }, key: `household-pg-allocation-${index}`,
    }));
    const attempts = await Promise.all(allocations.map(({ data, key }) =>
      fixture.command(ALICE, 4, "allocation", data, key)));
    assert.deepEqual(attempts.map(result => result.statusCode).sort(), [200, 409]);
    const rejected = allocations[attempts.findIndex(attempt => attempt.statusCode === 409)];
    const overallocated = await fixture.command(ALICE, 5, "allocation", rejected.data, rejected.key);
    assert.equal(overallocated.statusCode, 422, JSON.stringify(overallocated.body));

    const secondRuntime = await householdFixture({ database, kvBackend: new InMemoryKVBackend() });
    assert.equal(ok(await secondRuntime.read()).revision, 5);
    assert.deepEqual(ok(await secondRuntime.exportData()).workspace.allocations.map(row => row.amount), ["75"]);
    assert.deepEqual(ok(await secondRuntime.command(ALICE, 0, "account", accountData, accountKey)), account);
    assert.equal(ok(await secondRuntime.read(BOB)).revision, 0);

    const bob = ok(await fixture.command(BOB, 0, "account", {
      kind: "asset", name: "Bob synthetic funds",
    }, accountKey));
    assert.notEqual(bob.id, account.id);
    assert.equal((await fixture.command(BOB, 1, "balance", basis, "household-pg-foreign")).statusCode, 404);
    assert.equal(JSON.stringify(ok(await fixture.exportData(BOB))).includes(account.id), false);

    t.mock.timers.enable({ apis: ["Date"], now: new Date(`${JANUARY_START}T08:30:00.000Z`) });
    fixture.renewToken(ALICE);
    fixture.renewToken(BOB);
    const owner = { appId: "lighttick" as const, userId: ALICE };
    const investmentId = "inv-household-pg-legacy";
    const investmentPath = `investments/accounts/${investmentId}`;
    ok(await fixture.request(ALICE, investmentPath, {
      method: "PUT", key: "household-pg-investment",
      body: { base_revision: 0, name: "Existing portfolio", currency: "CNY", baseline_date: "2026-01-01",
        opening_cash: "100", opening_positions: [] },
    }));
    const worker = fixture.runtime.services.lighttickRuntime.worker?.portfolio;
    assert.ok(worker);
    async function adopt(date: string) {
      const path = `${investmentPath}/portfolio/work`;
      const work = ok(await fixture.request<PortfolioWork>(ALICE, path, {
        method: "POST", key: `household-pg-valuation-${date}`, body: { kind: "valuation", base_revision: 1, date, sources: {} },
      }));
      await worker!.execute(owner, work.id);
      const completed = ok(await fixture.request<PortfolioWork>(ALICE, `${path}/${work.id}`));
      assert.equal(completed.output?.kind, "valuation");
      return ok(await fixture.request<SavedPortfolio>(ALICE, `${path}/${work.id}/adopt`, {
        method: "POST", key: `household-pg-adopt-${date}`, body: { base_revision: 1, preview_digest: completed.output.preview_digest },
      }));
    }
    const older = await adopt("2026-01-01");
    const latest = await adopt(JANUARY_START);
    await reader.query(`UPDATE zook_lighttick_portfolio_saved
      SET payload = payload || jsonb_build_object('legacy_padding', repeat('x', 8 * 1024 * 1024))
      WHERE app_id='lighttick' AND user_id=$1 AND id=$2`, [ALICE, older.id]);
    await assert.rejects(repository.investments.portfolio.saved(owner, investmentId), { statusCode: 413 });
    const householdInvestment = ok(await fixture.command(ALICE, 5, "account", {
      kind: "investment", name: "Linked portfolio", investment_account_id: investmentId,
    }, "household-pg-link-large-portfolio"));
    assert.equal(householdInvestment.revision, 6);
    const linked = ok(await fixture.read()).accounts.find(item => item.id === householdInvestment.id);
    assert.equal(linked?.valuation_id, latest.id);
    assert.equal(linked.balance, "100");

    await fixture.setScope("core");
    const blocked = await fixture.command(ALICE, 6, "account", accountData, "household-pg-core-blocks-write");
    assert.equal(blocked.body.code, "LIGHTTICK_CAPABILITY_UNAVAILABLE");
    assert.equal(ok(await fixture.exportData()).workspace.revision, 6);
    assert.equal((await fixture.deleteMember(ALICE)).statusCode, 200);
    const workspaceRows = await reader.query("SELECT user_id, revision FROM zook_lighttick_household_finance ORDER BY user_id");
    assert.deepEqual(workspaceRows.rows, [{ user_id: BOB, revision: 1 }]);
    assert.equal(await repository.getOperation({ appId: "lighttick", userId: ALICE }, accountKey), undefined);
    assert.equal((await repository.getOperation({ appId: "lighttick", userId: BOB }, accountKey))?.entityId, bob.id);
    assert.equal((await fixture.exportData()).statusCode, 401);
    assert.equal(ok(await fixture.exportData(BOB)).workspace.accounts[0].name, "Bob synthetic funds");
  } finally {
    await reader.end();
    await database?.close();
  }
});
