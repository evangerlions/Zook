import assert from "node:assert/strict";
import test from "node:test";
import Ajv from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import { LightTickHouseholdReceiptSchema, LightTickHouseholdViewSchema } from "../../src/generated/openapi/public-contracts.generated.ts";
import type { HouseholdReport } from "../../src/modules/lighttick/household-finance/household-finance.types.ts";
import type { InvestmentInstrument } from "../../src/modules/lighttick/investments/investment.types.ts";
import type { LedgerWork } from "../../src/modules/lighttick/investments/ledger.types.ts";
import type { PortfolioWork, SavedPortfolio } from "../../src/modules/lighttick/investments/portfolio/portfolio.types.ts";
import { ALICE, BOB, HOUSEHOLD_PATH, JANUARY_START, householdFixture, ok } from "../support/lighttick-household-finance-fixture.ts";

const owner = { appId: "lighttick" as const, userId: ALICE };

async function adoptValuation(fixture: Awaited<ReturnType<typeof householdFixture>>, investmentPath: string,
  base_revision: number, date: string) {
  const portfolioPath = `${investmentPath}/portfolio`;
  const work = ok(await fixture.request<PortfolioWork>(ALICE, `${portfolioPath}/work`, {
    method: "POST", key: `household-investment-preview-${date}`,
    body: { kind: "valuation", base_revision, date, sources: {} },
  }));
  const worker = fixture.runtime.services.lighttickRuntime.worker?.portfolio;
  assert.ok(worker);
  await worker.execute(owner, work.id);
  const completed = ok(await fixture.request<PortfolioWork>(ALICE, `${portfolioPath}/work/${work.id}`));
  assert.equal(completed.status, "succeeded");
  assert.equal(completed.output?.kind, "valuation");
  return ok(await fixture.request<SavedPortfolio>(ALICE, `${portfolioPath}/work/${work.id}/adopt`, {
    method: "POST", key: `household-investment-adopt-${date}`,
    body: { base_revision, preview_digest: completed.output.preview_digest },
  }));
}

test("household commands and exports enforce owner isolation, revision checks, idempotency and scope", async () => {
  const fixture = await householdFixture();
  const ajv = new Ajv({ strict: false });
  addFormats(ajv);
  const checkedView = ajv.compile(LightTickHouseholdViewSchema);
  const checkedReceipt = ajv.compile(LightTickHouseholdReceiptSchema);
  const account = { kind: "asset", name: "Alice private cash" };
  const key = "household-api-alice-account";
  const empty = ok(await fixture.read());
  assert.equal(checkedView(empty), true, JSON.stringify(checkedView.errors));
  assert.equal(empty.revision, 0);
  assert.equal((await fixture.command(ALICE, 0, "account", account)).statusCode, 400);
  const accepted = ok(await fixture.command(ALICE, 0, "account", account, key));
  assert.equal(checkedReceipt(accepted), true, JSON.stringify(checkedReceipt.errors));
  assert.equal(accepted.revision, 1);
  assert.ok(accepted.id);
  assert.deepEqual(ok(await fixture.command(ALICE, 0, "account", account, key)), accepted);
  assert.equal((await fixture.command(ALICE, 0, "account", { ...account, name: "Different input" }, key)).statusCode, 409);
  assert.equal((await fixture.command(ALICE, 0, "account", account, "household-api-other-key")).statusCode, 409);

  assert.equal(ok(await fixture.read(BOB)).revision, 0);
  assert.deepEqual(ok(await fixture.read(BOB)).accounts, []);
  assert.equal((await fixture.command(BOB, 0, "balance", {
    account_id: accepted.id, date: JANUARY_START, balance: "12.50",
  }, "household-api-foreign-balance")).statusCode, 404);
  const bob = ok(await fixture.command(BOB, 0, "account", { ...account, name: "Bob private cash" }, key));
  assert.notEqual(bob.id, accepted.id);
  assert.equal(JSON.stringify(ok(await fixture.exportData(BOB))).includes("Alice private cash"), false);
  const exported = await fixture.exportData(ALICE);
  assert.equal(exported.headers?.["Cache-Control"], "no-store");
  assert.equal(ok(exported).workspace.revision, 1);
  assert.equal(ok(exported).workspace.accounts[0].id, accepted.id);
  assert.equal((await fixture.request(ALICE, HOUSEHOLD_PATH, {
    token: fixture.runtime.services.tokenService.issueAccessToken(ALICE, "app_a"),
  })).statusCode, 403);

  await fixture.setScope("core");
  const blocked = await fixture.command(ALICE, 1, "account", account, "household-api-blocked-core");
  assert.equal(blocked.body.code, "LIGHTTICK_CAPABILITY_UNAVAILABLE");
  assert.equal(ok(await fixture.read()).revision, 1);
  assert.equal(ok(await fixture.exportData()).workspace.revision, 1);
  await fixture.setScope("full");
  assert.equal(ok(await fixture.command(ALICE, 1, "account", account, "household-api-blocked-core")).revision, 2);
});

test("household snapshots and reservations use confirmed dates and prevent allocating the same funds twice", async () => {
  const fixture = await householdFixture();
  let revision = 0;
  async function append(kind: string, data: Record<string, unknown>) {
    const result = ok(await fixture.command(ALICE, revision, kind, data, `household-api-reservation-${revision}`));
    revision = result.revision;
    return result.id;
  }

  const liquid = await append("account", { kind: "asset", name: "Verified cash" });
  const deposit = await append("account", { kind: "asset", name: "Term deposit" });
  const liability = await append("account", { kind: "liability", name: "Credit card" });
  assert.equal((await fixture.command(ALICE, revision, "balance", {
    account_id: liquid, date: JANUARY_START, balance: 27000,
  }, "household-api-float-balance")).statusCode, 422);

  await append("balance", { account_id: liquid, date: JANUARY_START, balance: "27000", available: "27000" });
  await append("balance", { account_id: deposit, date: JANUARY_START, balance: "30000", available: "30000", available_on: "2026-01-15" });
  await append("balance", { account_id: liability, date: JANUARY_START, balance: "6000" });
  const tuition = await append("goal", { name: "Tuition", amount: "30000", due_date: "2026-01-10" });
  const emergency = await append("goal", { name: "Emergency", amount: "10000", due_date: "2026-02-01" });
  await append("allocation", { account_id: liquid, goal_id: tuition, amount: "20000" });
  await append("allocation", { account_id: deposit, goal_id: tuition, amount: "10000" });

  const overallocated = await fixture.command(ALICE, revision, "allocation", {
    account_id: liquid, goal_id: emergency, amount: "10000",
  }, "household-api-overallocation");
  assert.equal(overallocated.statusCode, 422, JSON.stringify(overallocated.body));
  const state = ok(await fixture.read());
  assert.equal(state.revision, revision);
  assert.equal(state.overview.assets, "57000");
  assert.equal(state.overview.liabilities, "6000");
  assert.equal(state.overview.net_assets, "51000");
  assert.equal(state.overview.available, "27000");
  assert.equal(state.allocations.length, 2);
  assert.deepEqual(state.goals.find(goal => goal.id === tuition), {
    id: tuition, name: "Tuition", amount: "30000", due_date: "2026-01-10",
    reserved: "30000", covered: "20000", expected: "0", gap: "10000",
  });
  assert.equal(ok(await fixture.exportData()).workspace.balances.length, 3);
});

test("linked household investments reflect adopted valuations and expose stale dates", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-10-26T08:30:00.000Z") });
  const fixture = await householdFixture();
  const date = "2026-10-26";
  const investmentId = "inv-household-linked-fixture";
  const investmentPath = `investments/accounts/${investmentId}`;
  const portfolioPath = `${investmentPath}/portfolio`;
  const { instrument } = ok(await fixture.request<{ instrument: InvestmentInstrument }>(ALICE, "investments/instruments", {
    method: "POST", key: "household-investment-instrument",
    body: { market: "FUND", kind: "fund", code: "000888", name: "Synthetic external fund" },
  }));
  ok(await fixture.request(ALICE, investmentPath, {
    method: "PUT", key: "household-investment-account",
    body: {
      base_revision: 0, name: "Existing portfolio", currency: "CNY", baseline_date: "2026-01-01",
      opening_cash: "200", opening_positions: [{ instrument_id: instrument.id, quantity: "10", cost: "15" }],
    },
  }));
  assert.equal((await fixture.command(BOB, 0, "account", {
    kind: "investment", name: "Foreign portfolio", investment_account_id: investmentId,
  }, "household-investment-private")).statusCode, 404);
  const account = ok(await fixture.command(ALICE, 0, "account", {
    kind: "investment", name: "Linked portfolio", investment_account_id: investmentId,
  }, "household-investment-link"));
  assert.equal((await fixture.command(ALICE, 1, "account", {
    kind: "investment", name: "Double link", investment_account_id: investmentId,
  }, "household-investment-double")).statusCode, 409);
  assert.equal((await fixture.command(ALICE, 1, "balance", {
    account_id: account.id, date, balance: "99999",
  }, "household-investment-second-source")).statusCode, 409);
  const missing = ok(await fixture.read(ALICE, { date }));
  assert.equal(missing.overview.complete, false);
  assert.equal(missing.accounts[0].balance, null);

  ok(await fixture.request(ALICE, `${portfolioPath}/facts/inv-household-nav-fixture`, {
    method: "PUT", key: "household-investment-nav",
    body: {
      base_revision: 0, base_account_revision: 1, kind: "fund_nav", instrument_id: instrument.id,
      date, nav: "10.1234567891", source_label: "Synthetic verified NAV",
    },
  }));
  const saved = await adoptValuation(fixture, investmentPath, 2, date);
  const store = fixture.runtime.services.lighttickRepository.investments.portfolio;
  t.mock.method(store, "saved", async () => { throw new Error("Portfolio report collection exceeds 8 MiB."); });
  const linked = ok(await fixture.read(ALICE, { date }));
  assert.equal(linked.accounts.length, 1);
  assert.equal(linked.accounts[0].valuation_id, saved.id);
  assert.equal(linked.overview.net_assets, "301.234567891");
  assert.equal(linked.overview.available, "0");
  assert.deepEqual(linked.accounts[0].holdings, [
    { instrument_id: instrument.id, name: "Synthetic external fund", kind: "fund", market_value: "101.234567891" },
  ]);
  t.mock.timers.setTime(new Date("2026-10-27T08:30:00.000Z").getTime());
  fixture.renewToken(ALICE);
  const stale = ok(await fixture.read(ALICE, { date: "2026-10-27" }));
  assert.equal(stale.accounts[0].date, date);
  assert.equal(stale.accounts[0].stale, true);
  assert.equal(stale.overview.net_assets, null);
});

test("monthly reports keep adopted amounts when a source observation changes and mark unknown profit", async () => {
  const fixture = await householdFixture();
  let revision = 0;
  async function append(kind: string, data: Record<string, unknown>) {
    const result = ok(await fixture.command(ALICE, revision, kind, data, `household-api-report-${revision}`));
    revision = result.revision;
    return result.id;
  }
  const account = await append("account", { kind: "investment", name: "Manual brokerage snapshot" });
  const opening = await append("balance", { account_id: account, date: "2025-12-31", balance: "100" });
  const closing = await append("balance", { account_id: account, date: "2026-01-31", balance: "110" });
  const expected = {
    date: "2026-01-31", month: "2026-01", opening_net_assets: "100", closing_net_assets: "110",
    net_change: "10", net_investment_flow: null, investment_profit: null, complete: true,
  };
  const readJanuary = () => fixture.read(ALICE, { date: "2026-02-02", month: "2026-01" });
  function assertJanuary(report: HouseholdReport) {
    for (const [field, value] of Object.entries(expected)) assert.equal(report[field as keyof typeof expected], value, field);
  }
  assertJanuary(ok(await readJanuary()).report_preview);
  const report = await append("report", { month: "2026-01" });
  const adopted = ok(await readJanuary()).reports[0];
  assert.equal(adopted.id, report);
  assertJanuary(adopted);
  assert.deepEqual(adopted.opening_sources, [{ account_id: account, source_id: opening }]);
  assert.deepEqual(adopted.closing_sources, [{ account_id: account, source_id: closing }]);
  const revisedClosing = await append("balance", { account_id: account, date: "2026-01-31", balance: "120" });
  const revised = ok(await readJanuary());
  assert.deepEqual(revised.reports[0], adopted);
  assert.equal(revised.report_preview.closing_net_assets, "120");
  assert.equal(revised.report_preview.investment_profit, null);
  assert.deepEqual(revised.report_preview.closing_sources, [{ account_id: account, source_id: revisedClosing }]);
});

test("monthly investment profit is published only after flows are confirmed", async t => {
  const openingDate = "2026-09-30";
  const closingDate = "2026-10-26";
  t.mock.timers.enable({ apis: ["Date"], now: new Date(`${openingDate}T08:30:00.000Z`) });
  const fixture = await householdFixture();
  const investmentId = "inv-household-report-fixture";
  const investmentPath = `investments/accounts/${investmentId}`;
  ok(await fixture.request(ALICE, investmentPath, {
    method: "PUT", key: "household-profit-investment-account",
    body: { base_revision: 0, name: "Existing portfolio", currency: "CNY",
      baseline_date: openingDate, opening_cash: "30000", opening_positions: [] },
  }));
  const houseAccount = ok(await fixture.command(ALICE, 0, "account", {
    kind: "investment", name: "Brokerage cash", investment_account_id: investmentId,
  }, "household-profit-investment-link"));
  const openingValuation = await adoptValuation(fixture, investmentPath, 1, openingDate);

  t.mock.timers.setTime(new Date(`${closingDate}T08:30:00.000Z`).getTime());
  fixture.renewToken(ALICE);
  const worker = fixture.runtime.services.lighttickRuntime.worker?.investments;
  assert.ok(worker);
  for (const [kind, amount, base_revision] of [["deposit", "5000", 1], ["interest", "1000", 2]] as const) {
    const event = ok(await fixture.request<LedgerWork>(ALICE, `${investmentPath}/events`, {
      method: "POST", key: `household-profit-${kind}`,
      body: { base_revision, business_date: "2026-10-23", kind: "cash", cash: { kind, amount } },
    }));
    await worker.execute(owner, event.id);
    assert.equal(ok(await fixture.request<LedgerWork>(ALICE, `investments/work/${event.id}`)).status, "succeeded");
  }
  const closingValuation = await adoptValuation(fixture, investmentPath, 3, closingDate);
  const view = () => fixture.read(ALICE, { date: closingDate, month: "2026-10" });
  const preview = ok(await view()).report_preview;
  assert.equal(preview.net_change, "6000");
  assert.equal(preview.investment_profit, null);
  ok(await fixture.command(ALICE, 1, "report", { month: "2026-10", flows_confirmed: true }, "household-profit-confirmed"));
  const report = ok(await view()).reports[0];
  assert.equal(report.net_investment_flow, "5000");
  assert.equal(report.investment_profit, "1000");
  assert.deepEqual(report.opening_sources, [{ account_id: houseAccount.id, source_id: openingValuation.id }]);
  assert.deepEqual(report.closing_sources, [{ account_id: houseAccount.id, source_id: closingValuation.id }]);
  const analyze = (options: Record<string, unknown>, user = ALICE) =>
    fixture.request<{ points: { code: string }[] }>(user, HOUSEHOLD_PATH + "/analysis", {
      method: "POST", body: { kind: "report", consent: true, month: "2026-10", ...options },
    });
  assert.equal(ok(await analyze({})).points[0].code, "report_profit_unknown");
  assert.equal(ok(await analyze({ flows_confirmed: true })).points[0].code, "report_profit_known");
  assert.equal(ok(await analyze({ report_id: report.id })).points[0].code, "report_profit_known");
  assert.equal((await analyze({ report_id: report.id, flows_confirmed: true })).statusCode, 422);
  fixture.renewToken(BOB);
  assert.equal((await analyze({ report_id: report.id }, BOB)).statusCode, 404);
});

test("reconciled transfers count once across statement cutoffs and never become available early", async () => {
  const fixture = await householdFixture();
  let revision = 0;
  async function append(kind: string, data: Record<string, unknown>) {
    const result = ok(await fixture.command(ALICE, revision, kind, data, `household-api-transfer-${revision}`));
    revision = result.revision;
    return result.id;
  }

  const from = await append("account", { kind: "asset", name: "Origin bank" });
  const to = await append("account", { kind: "asset", name: "Destination bank" });
  const debitDate = "2026-01-31";
  const creditDate = "2026-02-01";
  await append("balance", { account_id: from, date: "2025-12-31", balance: "100000" });
  await append("balance", { account_id: to, date: "2025-12-31", balance: "10000" });
  const debit = await append("balance", { account_id: from, date: debitDate, balance: "89980", available: "89980" });
  const waiting = await append("balance", { account_id: to, date: debitDate, balance: "10000", available: "10000" });
  const move = {
    from_account_id: from, to_account_id: to, amount: "10000", fee: "20", date: debitDate,
  };
  const unverified = await fixture.command(ALICE, revision, "transfer", {
    ...move, status: "pending", debit_observation_id: waiting, destination_observation_id: debit,
  }, "household-api-transfer-wrong-evidence");
  assert.equal(unverified.statusCode, 422, JSON.stringify(unverified.body));
  const evidence = { debit_observation_id: debit, destination_observation_id: waiting };
  const transfer = await append("transfer", { ...move, ...evidence, status: "pending" });
  const january = ok(await fixture.read(ALICE, { date: debitDate, month: "2026-01" }));
  assert.equal(january.overview.net_assets, "109980");
  assert.equal(january.overview.available, "99980");
  assert.equal(january.report_preview.net_change, "-20");

  const creditDayDebit = await append("balance", { account_id: from, date: creditDate, balance: "89980", available: "89980" });
  const creditDayWaiting = await append("balance", { account_id: to, date: creditDate, balance: "10000", available: "10000" });
  await append("transfer", { id: transfer, ...move, status: "pending",
    debit_observation_id: creditDayDebit, destination_observation_id: creditDayWaiting });
  await append("balance", { account_id: from, date: creditDate, balance: "89980", available: "89980" });
  await append("transfer", { id: transfer, ...move, status: "settled", settled_on: creditDate });
  const incomplete = ok(await fixture.read(ALICE, { date: creditDate }));
  assert.equal(incomplete.overview.complete, false);
  assert.equal(incomplete.overview.net_assets, null);
  assert.equal(incomplete.overview.in_transit, "0");
  await append("balance", { account_id: to, date: creditDate, balance: "20000", available: "20000" });
  const settled = ok(await fixture.read(ALICE, { date: creditDate }));
  assert.equal(settled.overview.net_assets, "109980");
  assert.equal(settled.overview.available, "109980");
  const historical = ok(await fixture.read(ALICE, { date: debitDate, month: "2026-01" }));
  assert.deepEqual(historical.overview, january.overview);
  assert.deepEqual(historical.report_preview, january.report_preview);
});
