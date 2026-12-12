import { LedgerDecimal as Decimal } from "../modules/lighttick/investments/decimal.ts";
import { InvestmentService } from "../modules/lighttick/investments/investment.service.ts";
import { InvestmentJournalService } from "../modules/lighttick/investments/journal/journal.service.ts";
import { HouseholdFinanceService } from "../modules/lighttick/household-finance/household-finance.service.ts";
import { resourceId, shanghaiDate } from "../modules/lighttick/household-finance/household-finance.validation.ts";
import { compareInvestment, investmentScenario, type InvestmentScenario } from "../modules/lighttick/household-finance/investment-preview.ts";
import { digest, fail, keys, object, text } from "../modules/lighttick/learning/native-learning.validation.ts";
import type { LightTickRuntime } from "../modules/lighttick/lighttick-runtime.ts";
import type { LightTickOwner } from "../modules/lighttick/lighttick.types.ts";
import type { HttpRequest } from "../shared/types.ts";
import { bodyOf, idempotencyKeyOf } from "./lighttick-v1-http.ts";

const prefix = "/api/v1/lighttick/household-finance/";
const analysisPaths = new Set(["investment-preview", "investment-decisions", "analysis"]);
type Workspace = Awaited<ReturnType<HouseholdFinanceService["read"]>>;
type Point = { code: string; message: string };

function availableAfterObligations(workspace: Workspace, cutoff: string) {
  let amount = new Decimal(0);
  const eligible = workspace.accounts.filter(account =>
    account.kind !== "liability" && !account.investment_account_id && !account.stale);
  const availableAccounts = new Set<string>();
  for (const account of eligible) {
    if (account.available === null) continue;
    if (account.available_on === null || account.available_on < cutoff || account.available_on <= workspace.date) {
      amount = amount.plus(account.available);
      availableAccounts.add(account.id);
    }
  }
  if (!eligible.some(account => account.available !== null)) return null;
  const linked = new Map<string, InstanceType<typeof Decimal>>();
  for (const obligation of workspace.obligations) {
    if (obligation.direction !== "outgoing" || obligation.status === "settled" || obligation.due_date > cutoff) continue;
    if (obligation.goal_id) {
      linked.set(obligation.goal_id, (linked.get(obligation.goal_id) ?? new Decimal(0)).plus(obligation.amount));
    } else {
      amount = amount.minus(obligation.amount);
    }
  }
  for (const goal of workspace.goals) {
    const due = linked.get(goal.id) ?? new Decimal(0);
    linked.delete(goal.id);
    const reserved = workspace.allocations.filter(row => row.goal_id === goal.id && availableAccounts.has(row.account_id))
      .reduce((total, row) => total.plus(row.amount), new Decimal(0));
    amount = amount.minus(Decimal.max(due, reserved));
  }
  for (const due of linked.values()) amount = amount.minus(due);
  return amount.toFixed();
}

async function preview(runtime: LightTickRuntime, service: HouseholdFinanceService, owner: LightTickOwner,
  scenario: InvestmentScenario) {
  const workspace = await service.read(owner);
  const account = workspace.accounts.find(row => row.id === scenario.account_id && row.kind === "investment");
  if (!account?.investment_account_id) fail(404, "Linked investment account is unavailable.");
  const investmentAccount = await runtime.repository.investments.account(owner, account.investment_account_id);
  if (!investmentAccount || investmentAccount.archived) fail(404, "Linked investment account is unavailable.");
  const instrument = await runtime.repository.investments.instrument(owner, scenario.instrument_id);
  if (!instrument || instrument.archived) fail(404, "Investment instrument is unavailable.");
  if ((instrument.kind === "fund" && ["sell", "reduce"].includes(scenario.action)) ||
    (instrument.kind !== "fund" && scenario.action === "redeem")) fail(422, "Trade type does not match the investment instrument.");
  const position = account.holdings.find(row => row.instrument_id === instrument.id);
  const complete = !!account.valuation_id && (account.valuation_verified ?? !account.stale) && account.balance !== null &&
    account.holdings.every(holding => holding.market_value !== null);
  const basis = {
    date: workspace.date, revision: workspace.revision, investmentAccountId: account.investment_account_id,
    valuationId: account.valuation_id ?? null, valuationDate: account.date,
    holdingsValue: complete ? account.holdings.reduce((sum, row) => sum.plus(row.market_value!), new Decimal(0)).toFixed() : null,
    holdingValue: complete ? position?.market_value ?? "0" : null,
    householdCash: availableAfterObligations(workspace, scenario.check_on), brokerCash: account.trading_cash ?? null,
    householdCashPartial: workspace.accounts.some(row => row.kind !== "liability" && !row.investment_account_id &&
      (row.stale || row.available === null)),
    goalsNeedFunding: workspace.goals.some(row => row.due_date <= scenario.check_on && new Decimal(row.gap).gt(0)),
  };
  return { ...compareInvestment(scenario, basis), investmentAccountId: basis.investmentAccountId };
}

const investmentMessages: Record<string, string> = {
  valuation_incomplete: "核对持仓及已保存估值，再比较投资仓位。",
  valuation_dated: "这是按标注日期的已保存估值计算的情景。请核对执行时的报价。",
  fee_unknown: "核对交易或赎回费用，再确认净额。",
  household_cash_unknown: "补录已核对的家庭可用余额。",
  household_cash_partial: "本次现金只覆盖已核对的账户，请检查其他余额和待付款。",
  household_goals_pending: "用钱日前还有未补足的目标，请先查看目标缺口。",
  broker_cash_unknown: "向券商核对证券账户的可用资金。",
  broker_cash_insufficient: "拟用券商资金超过已核对的可用余额。",
  proceeds_unavailable_by_due_date: "先确认净款会在用钱日之前到达家庭账户。",
  cash_floor_shortfall: "这个方案低于设置的家庭现金底线。",
  concentration_limit: "模拟后的仓位超过本人设置的上限。",
};

async function reserveAiReview(runtime: LightTickRuntime, owner: LightTickOwner, authorize: () => Promise<void>, now: Date) {
  const repo = runtime.repository;
  const stamp = now.toISOString();
  const day = shanghaiDate(now);
  return repo.transaction(owner, async () => {
    await authorize();
    for (let slot = 0; slot < 6; slot++) {
      const operationId = `household-finance:review:${day}:${slot}`;
      if (await repo.getOperation(owner, operationId)) continue;
      await repo.saveOperation({ ...owner, operationId, deviceId: "household-finance", entityType: "household_ai_budget",
        entityId: day, action: "reserve", payloadHash: digest(operationId), requestPayload: {}, resultPayload: {},
        status: "accepted", createdAt: stamp, updatedAt: stamp });
      return true;
    }
    return false;
  });
}

export async function handleHouseholdAnalysisRequest(runtime: LightTickRuntime, owner: LightTickOwner,
  request: HttpRequest, authorize: () => Promise<void>) {
  if (request.method !== "POST" || !request.path.startsWith(prefix)) return;
  const path = request.path.slice(prefix.length);
  if (!analysisPaths.has(path)) return;
  const body = bodyOf(request);
  if (Buffer.byteLength(JSON.stringify(body)) > 12_288) fail(413, "Analysis request exceeds capacity.");
  const clock = () => runtime.today.now();
  const service = new HouseholdFinanceService(runtime.repository, authorize, clock);
  await authorize();
  if (path === "investment-preview") {
    const { investmentAccountId: _, ...result } = await preview(runtime, service, owner, investmentScenario(body));
    return result;
  }
  if (path === "investment-decisions") {
    keys(body, ["preview_id", "scenario", "reason", "counterevidence", "review_on"]);
    const scenario = investmentScenario(body.scenario);
    const key = idempotencyKeyOf(request);
    const decisionId = "inv-" + digest([owner, key, "household-investment-decision"]).slice(0, 36);
    const commands = new InvestmentService(runtime.repository, authorize, clock);
    return commands.command(owner, key, "household_investment_decision", decisionId, "save", body, async () => {
      const { investmentAccountId, ...result } = await preview(runtime, service, owner, scenario);
      if (result.preview_id !== body.preview_id) fail(409, "The investment preview changed; compare again before saving.");
      if (result.issues.includes("valuation_incomplete")) fail(422, "A known valuation is required to adopt this scenario.");
      const journal = new InvestmentJournalService(runtime.repository, authorize, clock);
      const decision = await journal.saveDecision(owner, decisionId, {
        base_revision: 0, instrument_id: scenario.instrument_id, account_id: investmentAccountId,
        action: scenario.action === "redeem" ? "sell" : scenario.action,
        reason: text(body.reason, 2000, true), counterevidence: body.counterevidence,
        review_on: body.review_on ?? null,
        trigger: `家庭情景 ${result.preview_id} · 估值 ${result.source.valuation_id} · 假设金额 ¥${result.amount} · 费用 ${result.fee ?? "待核对"} · 用钱日 ${scenario.check_on}`,
      }, "hf-journal-" + digest([owner, key]).slice(0, 40));
      await service.recordInvestmentDecision(owner, { decision_id: decision.id, decision_revision: decision.revision,
        preview_id: result.preview_id, scenario, comparison: result, created_at: decision.recorded_at });
      return { decision_id: decision.id, preview_id: result.preview_id };
    }, {});
  }

  if (body.consent !== true) fail(422, "Confirm use of the selected data for analysis.");
  let points: Point[];
  let readSource: () => Promise<unknown>;
  let frozenSource: unknown;
  switch (body.kind) {
    case "goal": {
      keys(body, ["kind", "goal_id", "consent"]);
      const read = async () => (await service.read(owner)).goals.find(row => row.id === body.goal_id);
      const goal = await read();
      if (!goal) fail(404, "Goal is unavailable.");
      readSource = read;
      frozenSource = goal;
      points = new Decimal(goal.gap).gt(0) ? [
        { code: "goal_funding_gap", message: "按已确认的资金口径，目标还有缺口。先核对预留和最晚到账日期。" },
        { code: "goal_expected_pending", message: "预计资金按原日期展示，实际到账后可重新核对。" },
      ] : [{ code: "goal_covered", message: "已核对的资金覆盖目标。临近用钱日时可复查。" }];
      break;
    }
    case "report": {
      keys(body, ["kind", "month", "consent", "report_id", "flows_confirmed"]);
      const month = text(body.month, 7, true);
      const id = body.report_id === undefined ? undefined : resourceId(body.report_id);
      if (body.flows_confirmed !== undefined && (id || typeof body.flows_confirmed !== "boolean"))
        fail(422, "Select a saved report or confirm flows for the preview.");
      const read = async () => {
        const workspace = await service.read(owner, undefined, month, body.flows_confirmed ? "1" : undefined);
        return id ? workspace.reports.find(row => row.id === id && row.month === month) : workspace.report_preview;
      };
      const report = await read();
      if (!report) fail(404, "Report is unavailable.");
      readSource = read;
      frozenSource = report;
      points = report?.investment_profit == null
        ? [{ code: "report_profit_unknown", message: "先核对期初期末的投资范围和资金流，再解释投资盈亏。" }]
        : [{ code: "report_profit_known", message: "本期投资盈亏基于同一范围的估值，并已剔除净投入。" }];
      points.push(report?.complete
        ? { code: "report_scope_checked", message: "在同一盘点范围内查看净资产变化，再确定下一期的资金安排。" }
        : { code: "report_scope_incomplete", message: "当前净资产变化存在对账缺项或范围差异，优先补齐这些来源。" });
      break;
    }
    case "investment": {
      keys(body, ["kind", "scenario", "consent", "preview_id"]);
      const previewId = text(body.preview_id, 128, true);
      const scenario = investmentScenario(body.scenario);
      const read = () => preview(runtime, service, owner, scenario);
      const result = await read();
      if (result.preview_id !== previewId) fail(409, "The investment preview changed; compare again before analysis.");
      readSource = read;
      frozenSource = result;
      points = result.issues.map(code => ({ code, message: investmentMessages[code] ?? "复查本项估值依据。" }));
      if (points.length === 0) points.push({ code: "scenario_conditions_met", message: "按此情景及当前证据，方案满足已设约束。执行前可复查价格与到账。" });
      break;
    }
    default: fail(422, "Unknown household analysis type.");
  }
  const caseKind = body.kind as "goal" | "report" | "investment";
  let mode: "rules" | "ai" = "rules";
  if (runtime.householdFinanceReview && points.length > 1 && await reserveAiReview(runtime, owner, authorize, clock())) {
    const byCode = new Map(points.map(point => [point.code, point]));
    // Route only classification labels. Account identifiers, amounts and dates remain in Zook.
    try {
      const order = await runtime.householdFinanceReview(owner, caseKind, [...byCode.keys()]);
      if (order.length === points.length && new Set(order).size === order.length && order.every(code => byCode.has(code))) {
        points = order.map(code => byCode.get(code)!);
        mode = "ai";
      }
    } catch { /* The grounded findings are still available. */ }
    if (digest(await readSource() ?? null) !== digest(frozenSource ?? null))
      fail(409, "The facts changed while the analysis was being reviewed. Refresh to compare the current view.");
  }
  await authorize();
  return { mode, points, reviewed_at: clock().toISOString() };
}
