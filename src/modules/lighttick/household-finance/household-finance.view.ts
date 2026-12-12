import type { LightTickRepository } from "../lighttick.repository.ts";
import type { LightTickOwner } from "../lighttick.types.ts";
import type { InvestmentInstrument } from "../investments/investment.types.ts";
import { projectLedger } from "../investments/ledger.projection.ts";
import { financialDigest } from "../investments/portfolio/portfolio.engine.ts";
import type { HouseholdAccount, HouseholdAccountView, HouseholdTransfer, HouseholdWorkspace } from "./household-finance.types.ts";
import { Money } from "./household-finance.validation.ts";

export function sum(values: Iterable<string | null>): DecimalValue {
  return [...values].reduce<DecimalValue>((value, next) => next === null ? value : value.plus(next), new Money(0));
}

type DecimalValue = InstanceType<typeof Money>;

function accountBase(account: HouseholdAccount): HouseholdAccountView {
  return {
    id: account.id, name: account.name, kind: account.kind, investment_account_id: account.investment_account_id,
    date: null, balance: null, available: null, available_on: null, stale: true, holdings: [],
  };
}

async function linkedAccount(
  repo: LightTickRepository, owner: LightTickOwner, account: HouseholdAccount,
  date: string, instruments: Map<string, InvestmentInstrument>,
): Promise<HouseholdAccountView> {
  const view = accountBase(account);
  const id = account.investment_account_id!;
  const investment = await repo.investments.account(owner, id);
  if (!investment) return { ...view, valuation_id: null };
  const valuation = await repo.investments.portfolio.latestSavedValuationAt(owner, id, date);
  if (!valuation) return { ...view, valuation_id: null };
  const { output } = valuation;
  const events = await repo.investments.ledger.events(owner, id);
  const facts = await repo.investments.portfolio.facts(owner, id);
  const projected = projectLedger(events).active;
  const hasUnreflectedEvents = projected.some(row => row.input.business_date > output.date && row.input.business_date <= date);
  const isObsolete = output.ledger_digest !== financialDigest({ account: investment, events, facts }, output.date, projected)
    || hasUnreflectedEvents || output.notices.length > 0 || !output.balance.cash_verified
    || facts.some(fact => fact.kind === "notice" && fact.status === "open" && fact.date <= date);
  return {
    ...view, date: output.date, balance: output.balance.equity, stale: isObsolete || output.date !== date,
    valuation_id: valuation.id,
    valuation_verified: !isObsolete && output.balance.equity !== null,
    trading_cash: !isObsolete ? output.balance.cash : null,
    holdings: output.balance.positions.filter(position => new Money(position.quantity).gt(0)).map(position => {
      const item = instruments.get(position.instrument_id);
      return {
        instrument_id: position.instrument_id, name: item?.name ?? position.instrument_id,
        ...(item ? { kind: item.kind } : {}),
        market_value: !isObsolete && position.quantity_verified ? position.market_value : null,
      };
    }),
  };
}

export async function accountsAt(repo: LightTickRepository, owner: LightTickOwner, workspace: HouseholdWorkspace, date: string) {
  const active = workspace.accounts.filter(account => account.created_on <= date ||
    workspace.balances.some(balance => balance.account_id === account.id && balance.date <= date));
  const instruments = new Map((active.some(account => account.investment_account_id)
    ? await repo.investments.instruments(owner) : []).map(row => [row.id, row]));
  return Promise.all(active.map(async account => {
    if (account.investment_account_id) return linkedAccount(repo, owner, account, date, instruments);
    const snapshot = workspace.balances.reduce<HouseholdWorkspace["balances"][number] | undefined>((latest, row) =>
      row.account_id === account.id && row.date <= date && (!latest || row.date >= latest.date) ? row : latest, undefined);
    if (!snapshot) return accountBase(account);
    const availableOn = snapshot.available_on ?? snapshot.date;
    return {
      ...accountBase(account), date: snapshot.date, balance: snapshot.balance,
      available: snapshot.date === date || availableOn > date ? snapshot.available : null,
      available_on: snapshot.available === null ? null : availableOn, stale: snapshot.date !== date,
      observation_id: snapshot.id,
    };
  }));
}

export function transferPendingAt(transfer: HouseholdTransfer, date: string) {
  return transfer.date <= date && (transfer.status === "pending" || (transfer.settled_on ?? transfer.date) > date);
}

export function transfersAt(workspace: HouseholdWorkspace, date: string) {
  return workspace.transfers.filter(transfer => transfer.date <= date).map(({ reconciliations: _, ...transfer }) =>
    ({ ...transfer, status: transferPendingAt(transfer, date) ? "pending" as const : "settled" as const }));
}

export function overviewAt(accounts: HouseholdAccountView[], workspace: HouseholdWorkspace, date: string) {
  const accountsById = new Map(accounts.map(row => [row.id, row]));
  let inTransit = new Money(0), unresolvedTransfer = false;
  for (const transfer of workspace.transfers) {
    const pending = transferPendingAt(transfer, date);
    const matchingCutoff = transfer.reconciliations?.find(row => row.date === date);
    if (!pending && !(transfer.status === "settled" && transfer.settled_on === date && matchingCutoff)) continue;
    const from = accountsById.get(transfer.from_account_id), to = accountsById.get(transfer.to_account_id);
    const destinationStillBeforeArrival = !!matchingCutoff && to?.observation_id === matchingCutoff.destination_observation_id;
    const matched = destinationStillBeforeArrival && from?.observation_id === matchingCutoff.debit_observation_id;
    if (pending && matched) inTransit = inTransit.plus(transfer.amount);
    else if (pending || destinationStillBeforeArrival) unresolvedTransfer = true;
  }
  const assets = sum(accounts.filter(row => row.kind !== "liability").map(row => row.balance)).plus(inTransit);
  const liabilities = sum(accounts.filter(row => row.kind === "liability").map(row => row.balance));
  const available = sum(accounts.filter(row => row.kind !== "liability" && row.available_on && row.available_on <= date)
    .map(row => row.available));
  const complete = accounts.length > 0 && accounts.every(row => row.balance !== null && !row.stale) && !unresolvedTransfer;
  return {
    assets: assets.toFixed(), liabilities: liabilities.toFixed(),
    net_assets: complete ? assets.minus(liabilities).toFixed() : null, available: available.toFixed(),
    in_transit: inTransit.toFixed(), complete,
  };
}

export function goalsAt(accounts: HouseholdAccountView[], workspace: HouseholdWorkspace, date: string) {
  const remaining = new Map(accounts.map(row => [row.id, new Money(row.available ?? 0)]));
  const accountsById = new Map(accounts.map(row => [row.id, row]));
  return [...workspace.goals].sort((a, b) => a.due_date.localeCompare(b.due_date) || a.id.localeCompare(b.id)).map(goal => {
    const allocations = workspace.allocations.filter(row => row.goal_id === goal.id).sort((a, b) =>
      (accountsById.get(a.account_id)?.available_on ?? "").localeCompare(accountsById.get(b.account_id)?.available_on ?? ""));
    let covered = new Money(0), expected = new Money(0);
    const settled = sum(workspace.obligations.filter(row =>
      row.goal_id === goal.id && row.direction === "outgoing" && row.status === "settled" && (row.settled_on ?? row.due_date) <= date)
      .map(row => row.amount));
    covered = Money.min(goal.amount, settled);
    for (const allocation of allocations) {
      if (covered.plus(expected).gte(goal.amount)) break;
      const account = accountsById.get(allocation.account_id);
      const balance = remaining.get(allocation.account_id);
      if (!balance || !account?.available_on || account.available_on > goal.due_date ||
        (account.date !== null && account.date > goal.due_date)) continue;
      const value = Money.min(allocation.amount, balance, new Money(goal.amount).minus(covered).minus(expected));
      remaining.set(account.id, balance.minus(value));
      if (account.available_on <= date) covered = covered.plus(value);
      else expected = expected.plus(value);
    }
    return { ...goal, reserved: sum(allocations.map(row => row.amount)).toFixed(),
      covered: covered.toFixed(), expected: expected.toFixed(), gap: Money.max(0, new Money(goal.amount).minus(covered)).toFixed() };
  });
}

export function closingDay(month: string) {
  const next = new Date(month + "-01T00:00:00Z");
  next.setUTCMonth(next.getUTCMonth() + 1, 0);
  return next.toISOString().slice(0, 10);
}

async function investmentFlow(repo: LightTickRepository, owner: LightTickOwner, linkedIds: string[], start: string, end: string) {
  const flows = await Promise.all(linkedIds.map(async id => {
    const rows = projectLedger(await repo.investments.ledger.events(owner, id)).active;
    const cash = rows.flatMap(row => row.input.kind === "cash" && row.input.business_date > start && row.input.business_date <= end
      ? [row.input.cash] : []);
    return sum(cash.filter(row => row.kind === "deposit").map(row => row.amount))
      .minus(sum(cash.filter(row => row.kind === "withdrawal").map(row => row.amount))).toFixed();
  }));
  return sum(flows);
}

export async function reportAt(repo: LightTickRepository, owner: LightTickOwner, workspace: HouseholdWorkspace,
  date: string, month: string, flowsConfirmed = false) {
  const open = new Date(month + "-01T00:00:00Z");
  open.setUTCDate(0);
  const openingDate = open.toISOString().slice(0, 10);
  const closingDate = closingDay(month) < date ? closingDay(month) : date;
  const [initial, final] = await Promise.all([
    accountsAt(repo, owner, workspace, openingDate), accountsAt(repo, owner, workspace, closingDate),
  ]);
  const opening = overviewAt(initial, workspace, openingDate), closing = overviewAt(final, workspace, closingDate);
  const sameAccounts = initial.length === final.length && initial.every(row => final.some(item => item.id === row.id));
  const complete = sameAccounts && opening.complete && closing.complete;
  const initialInvestments = initial.filter(row => row.kind === "investment");
  const investments = final.filter(row => row.kind === "investment");
  const linkedIds = investments.flatMap(row => row.investment_account_id ? [row.investment_account_id] : []);
  const verifiedInvestment = flowsConfirmed && investments.length > 0 && linkedIds.length === investments.length
    && initialInvestments.length === investments.length
    && investments.every(account => initialInvestments.some(row => row.id === account.id)
      && account.balance !== null && !account.stale)
    && initialInvestments.every(account => account.balance !== null && !account.stale)
    && !workspace.transfers.some(row => (transferPendingAt(row, openingDate) || transferPendingAt(row, closingDate))
      && investments.some(account => account.id === row.from_account_id || account.id === row.to_account_id));
  const netFlow = verifiedInvestment ? await investmentFlow(repo, owner, linkedIds, openingDate, closingDate) : null;
  const sources = (rows: HouseholdAccountView[]) => rows.map(row => ({
    account_id: row.id, source_id: row.observation_id ?? row.valuation_id ?? null,
  }));
  return { month, date: closingDate, opening_date: openingDate, opening_sources: sources(initial), closing_sources: sources(final),
    scope_changed: !sameAccounts, flows_confirmed: flowsConfirmed,
    opening_net_assets: opening.net_assets, closing_net_assets: closing.net_assets,
    net_change: complete ? new Money(closing.net_assets!).minus(opening.net_assets!).toFixed() : null,
    net_investment_flow: netFlow?.toFixed() ?? null,
    investment_profit: netFlow ? sum(investments.map(row => row.balance)).minus(sum(initialInvestments.map(row => row.balance))).minus(netFlow).toFixed() : null,
    complete };
}
