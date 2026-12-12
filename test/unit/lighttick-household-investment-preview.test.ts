import assert from "node:assert/strict";
import test from "node:test";
import { compareInvestment, investmentScenario, type InvestmentBasis } from "../../src/modules/lighttick/household-finance/investment-preview.ts";

const basis: InvestmentBasis = {
  date: "2026-12-12", revision: 7, investmentAccountId: "inv-account-1234", valuationId: "inv-valuation-1234",
  holdingValue: "30000", holdingsValue: "100000", householdCash: "30000", brokerCash: "2000",
};
const trade = {
  account_id: "hf-brokerage-1234", instrument_id: "inv-symbol-1234", action: "add", amount: "15000", fee: "20",
  funding: "household", cash_floor: "20000", weight_ceiling: "35", shock_percent: "20", check_on: "2026-12-16",
};

test("purchase scenario uses an all-in budget with the same securities-only denominator", () => {
  const result = compareInvestment(investmentScenario(trade), basis);
  assert.equal(result.before.weight, "30.000000");
  assert.equal(result.after.portfolio_value, "114980");
  assert.equal(result.after.holding_value, "44980");
  assert.equal(result.after.weight, "39.119847");
  assert.equal(result.after.household_cash, "15000");
  assert.equal(result.cash_gap, "5000");
  assert.equal(result.after.stress_loss, "8996.00");
  assert.deepEqual(result.issues, ["cash_floor_shortfall", "concentration_limit"]);
});

test("broker funding checks existing trading cash instead of spending family cash", () => {
  const result = compareInvestment(investmentScenario({ ...trade, funding: "broker" }), basis);
  assert.equal(result.after.household_cash, "30000");
  assert.ok(result.issues.includes("broker_cash_insufficient"));
});

test("sale proceeds need a known net amount and an earlier cash availability date", () => {
  const sale = { ...trade, action: "sell", amount: "10000", fee: "20" };
  const late = compareInvestment(investmentScenario({ ...sale, available_on: "2026-12-16" }), basis);
  const early = compareInvestment(investmentScenario({ ...sale, available_on: "2026-12-15" }), basis);
  const unknownFee = compareInvestment(investmentScenario({ ...sale, available_on: "2026-12-15", fee: null }), basis);
  assert.equal(late.after.household_cash, "30000");
  assert.ok(late.issues.includes("proceeds_unavailable_by_due_date"));
  assert.equal(early.after.household_cash, "39980");
  assert.equal(unknownFee.after.household_cash, "30000");
  assert.ok(unknownFee.issues.includes("fee_unknown"));
});

test("unknown valuation and unknown purchase fee cannot create a weight", () => {
  const missing = compareInvestment(investmentScenario(trade), { ...basis, holdingValue: null, holdingsValue: null, valuationId: null });
  const unknownFee = compareInvestment(investmentScenario({ ...trade, fee: null }), basis);
  assert.equal(missing.after.weight, null);
  assert.equal(missing.after.stress_loss, null);
  assert.equal(unknownFee.after.weight, null);
  assert.equal(unknownFee.after.household_cash, "15000");
  assert.ok(missing.issues.includes("valuation_incomplete"));
});

test("source revisions and amended assumptions invalidate the earlier preview digest", () => {
  const original = compareInvestment(investmentScenario(trade), basis);
  const newer = compareInvestment(investmentScenario(trade), { ...basis, revision: basis.revision + 1 });
  const edited = compareInvestment(investmentScenario({ ...trade, amount: "5000" }), basis);
  assert.notEqual(original.preview_id, newer.preview_id);
  assert.notEqual(original.preview_id, edited.preview_id);
});
