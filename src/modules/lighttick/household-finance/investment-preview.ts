import { date } from "../actions/action.validation.ts";
import { decimalInput, LedgerDecimal as Decimal } from "../investments/decimal.ts";
import { investmentId } from "../investments/investment.service.ts";
import { choice } from "../investments/journal/journal.validation.ts";
import { digest, fail, keys, object, text } from "../learning/native-learning.validation.ts";

export function investmentScenario(input: unknown) {
  const body = object(input);
  keys(body, ["account_id", "instrument_id", "action", "amount", "fee", "funding", "cash_floor",
    "weight_ceiling", "shock_percent", "check_on", "available_on"]);
  const action = choice(body.action, ["hold", "buy", "add", "reduce", "sell", "redeem"] as const, "action");
  const amount = decimalInput(body.amount, action !== "hold");
  const fee = body.fee === null ? null : decimalInput(body.fee);
  const shock_percent = decimalInput(body.shock_percent);
  const weight_ceiling = body.weight_ceiling === null ? null : decimalInput(body.weight_ceiling);
  if (new Decimal(shock_percent).gt(100) || (weight_ceiling !== null && new Decimal(weight_ceiling).gt(100)))
    fail(422, "Scenario percentages cannot exceed 100.");
  if (action === "hold" && (amount !== "0" || fee !== "0")) fail(422, "A hold cannot have a trade amount or fee.");
  if (fee !== null && new Decimal(fee).gt(amount)) fail(422, "The fee cannot exceed the trade amount.");
  return {
    account_id: text(body.account_id, 100, true), instrument_id: investmentId(body.instrument_id), action, amount, fee,
    funding: choice(body.funding, ["household", "broker"] as const, "funding"),
    cash_floor: decimalInput(body.cash_floor), weight_ceiling, shock_percent, check_on: date(body.check_on),
    available_on: body.available_on == null ? null : date(body.available_on),
  };
}

export type InvestmentScenario = ReturnType<typeof investmentScenario>;

export interface InvestmentBasis {
  date: string;
  revision: number;
  investmentAccountId: string;
  valuationId: string | null;
  valuationDate?: string | null;
  holdingValue: string | null;
  holdingsValue: string | null;
  householdCash: string | null;
  householdCashPartial?: boolean;
  goalsNeedFunding?: boolean;
  brokerCash: string | null;
}

const decimal = (value: string | null) => value === null ? null : new Decimal(value);

export function compareInvestment(scenario: InvestmentScenario, basis: InvestmentBasis) {
  if (scenario.check_on < basis.date || (scenario.available_on && scenario.available_on < basis.date))
    fail(422, "Scenario dates cannot precede today.");
  const holding = decimal(basis.holdingValue);
  const portfolio = decimal(basis.holdingsValue);
  const cash = decimal(basis.householdCash);
  const amount = new Decimal(scenario.amount);
  const fee = decimal(scenario.fee);
  const shock = new Decimal(scenario.shock_percent).div(100);
  const hold = scenario.action === "hold";
  const adds = scenario.action === "buy" || scenario.action === "add";
  const issues: string[] = [];
  if (!basis.valuationId || holding === null || portfolio === null) issues.push("valuation_incomplete");
  else if (basis.valuationDate && basis.valuationDate < basis.date) issues.push("valuation_dated");
  if (fee === null) issues.push("fee_unknown");
  if (cash === null) issues.push("household_cash_unknown");
  else if (basis.householdCashPartial) issues.push("household_cash_partial");
  if (basis.goalsNeedFunding) issues.push("household_goals_pending");
  if (!hold && !adds && holding !== null && amount.gt(holding)) fail(422, "A sale cannot exceed the known holding value.");

  const portfolioDelta = hold ? new Decimal(0) : adds ? fee && amount.minus(fee) : amount.neg();
  const afterHolding = holding && portfolioDelta ? holding.plus(portfolioDelta) : null;
  const afterPortfolio = portfolio && portfolioDelta ? portfolio.plus(portfolioDelta) : null;
  let afterCash = cash;
  if (adds && scenario.funding === "household" && cash !== null) afterCash = cash.minus(amount);
  if (adds && scenario.funding === "broker") {
    if (basis.brokerCash === null) issues.push("broker_cash_unknown");
    else if (new Decimal(basis.brokerCash).lt(amount)) issues.push("broker_cash_insufficient");
  }
  if (!hold && !adds && scenario.funding === "household") {
    if (!scenario.available_on || scenario.available_on >= scenario.check_on) issues.push("proceeds_unavailable_by_due_date");
    else if (fee !== null && cash !== null) afterCash = cash.plus(amount.minus(fee));
  }
  const weight = (h: typeof holding, p: typeof portfolio) => h !== null && p?.gt(0) ? h.div(p).times(100) : null;
  const format = (h: typeof holding, p: typeof portfolio, c: typeof cash) => ({
    holding_value: h?.toFixed() ?? null, portfolio_value: p?.toFixed() ?? null,
    weight: weight(h, p)?.toFixed(6) ?? null, household_cash: c?.toFixed() ?? null,
    stress_loss: h?.times(shock).toFixed(2) ?? null,
  });
  const projectedWeight = weight(afterHolding, afterPortfolio);
  const cashGap = afterCash === null ? null : Decimal.max(0, new Decimal(scenario.cash_floor).minus(afterCash)).toFixed();
  const exceedsWeight = projectedWeight === null || scenario.weight_ceiling === null
    ? null : projectedWeight.gt(scenario.weight_ceiling);
  if (cashGap !== null && cashGap !== "0") issues.push("cash_floor_shortfall");
  if (exceedsWeight) issues.push("concentration_limit");
  return {
    preview_id: digest({ version: 1, scenario, basis }), date: basis.date,
    source: { account_id: scenario.account_id, instrument_id: scenario.instrument_id,
      valuation_id: basis.valuationId, valuation_date: basis.valuationDate ?? null },
    action: scenario.action, amount: scenario.amount, fee: scenario.fee,
    before: format(holding, portfolio, cash), after: format(afterHolding, afterPortfolio, afterCash),
    cash_gap: cashGap, over_weight: exceedsWeight, issues,
  };
}
