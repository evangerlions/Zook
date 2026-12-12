import { ApplicationError } from "../../../shared/errors.ts";
import { digest, fail, integer, keys, object } from "../learning/native-learning.validation.ts";
import type { LightTickRepository } from "../lighttick.repository.ts";
import type { LightTickOwner } from "../lighttick.types.ts";
import type { HouseholdDecisionSnapshot } from "./household-finance.types.ts";
import { emptyHouseholdWorkspace, type HouseholdWorkspace } from "./household-finance.types.ts";
import { amount, businessDate, capacityError, choice, label, Money, monthOf, resourceId, shanghaiDate } from "./household-finance.validation.ts";
import { accountsAt, goalsAt, overviewAt, reportAt, sum, transfersAt } from "./household-finance.view.ts";

const ENTITY = "household_finance";
const COMMAND_KINDS = ["account", "balance", "goal", "allocation", "obligation", "transfer", "report"] as const;
type CommandKind = typeof COMMAND_KINDS[number];

function existing<T extends { id: string }>(rows: T[], id: string): T {
  const row = rows.find(item => item.id === id);
  if (!row) fail(404, "找不到当前账号的记录。");
  return row;
}

function upsert<T extends { id: string }>(rows: T[], item: T, updating: boolean) {
  if (updating) rows[rows.indexOf(existing(rows, item.id))] = item;
  else rows.push(item);
}

function checkCapacity(workspace: HouseholdWorkspace) {
  if (workspace.accounts.length > 30 || workspace.balances.length > 3000 || workspace.goals.length > 100
    || workspace.allocations.length > 500 || workspace.obligations.length > 1000
    || workspace.transfers.length > 1000 || workspace.reports.length > 120
    || Buffer.byteLength(JSON.stringify(workspace)) > 1024 * 1024) throw capacityError();
}

export class HouseholdFinanceService {
  constructor(
    readonly repo: LightTickRepository,
    readonly authorize: () => Promise<void>,
    readonly clock: () => Date = () => new Date(),
  ) {}

  private async workspace(owner: LightTickOwner) {
    return await this.repo.householdFinance.get(owner) ?? emptyHouseholdWorkspace();
  }

  async read(owner: LightTickOwner, rawDate?: string, rawMonth?: string, rawFlowsConfirmed?: string) {
    const today = shanghaiDate(this.clock());
    const date = rawDate === undefined ? today : businessDate(rawDate);
    const month = rawMonth === undefined ? date.slice(0, 7) : monthOf(rawMonth);
    if (rawFlowsConfirmed !== undefined && !["0", "1"].includes(rawFlowsConfirmed))
      fail(422, "请明确是否已核对投资入出金。");
    if (date > today || month > date.slice(0, 7)) fail(422, "请选择已开始的盘点日期和月份。");
    return this.repo.transaction(owner, async () => {
      await this.authorize();
      const workspace = await this.workspace(owner);
      const accounts = await accountsAt(this.repo, owner, workspace, date);
      const report_preview = await reportAt(this.repo, owner, workspace, date, month, rawFlowsConfirmed === "1");
      return {
        revision: workspace.revision, date, accounts, goals: goalsAt(accounts, workspace, date),
        allocations: workspace.allocations, obligations: workspace.obligations, transfers: transfersAt(workspace, date),
        reports: [...workspace.reports].reverse(), decisions: [...workspace.decisions ?? []].reverse(),
        report_preview, overview: overviewAt(accounts, workspace, date),
      };
    });
  }

  async export(owner: LightTickOwner) {
    return this.repo.transaction(owner, async () => {
      await this.authorize();
      return { format_version: 1, workspace: await this.workspace(owner) };
    });
  }

  async recordInvestmentDecision(owner: LightTickOwner, decision: HouseholdDecisionSnapshot) {
    return this.repo.transaction(owner, async () => {
      await this.authorize();
      const current = await this.workspace(owner);
      const decisions = [...current.decisions ?? [], decision];
      if (decisions.length > 300) throw capacityError();
      const next = { ...current, decisions, revision: current.revision + 1, updated_at: this.clock().toISOString() };
      checkCapacity(next);
      await this.repo.householdFinance.save(owner, next, current.revision);
    });
  }

  async command(owner: LightTickOwner, body: Record<string, unknown>, key: string) {
    keys(body, ["base_revision", "kind", "data"]);
    if (!/^[A-Za-z0-9_-]{8,128}$/.test(key)) fail(422, "需要原请求编号。");
    if (Buffer.byteLength(JSON.stringify(body)) > 16000) throw capacityError();
    const base = integer(body.base_revision, 0, 2147483646);
    const kind = choice(body.kind, COMMAND_KINDS), data = object(body.data);
    const hash = digest(body);
    return this.repo.transaction(owner, async () => {
      await this.authorize();
      const existingReceipt = await this.repo.getOperation(owner, key);
      if (existingReceipt) {
        if (existingReceipt.entityType !== ENTITY || existingReceipt.action !== kind || existingReceipt.payloadHash !== hash)
          throw new ApplicationError(409, "LIGHTTICK_IDEMPOTENCY_MISMATCH", "原请求编号已用于另一项操作。");
        return { revision: Number(existingReceipt.resultPayload.revision), id: String(existingReceipt.resultPayload.id) };
      }
      const current = await this.workspace(owner);
      if (current.revision !== base) fail(409, "家庭理财资料已更新，请核对最新版本。");
      const now = this.clock(), timestamp = now.toISOString(), today = shanghaiDate(now);
      const id = await this.apply(owner, current, kind, data, today, "hf-" + digest([owner, key]).slice(0, 40));
      const workspace = { ...current, revision: base + 1, updated_at: timestamp };
      checkCapacity(workspace);
      const result = { revision: workspace.revision, id };
      await this.repo.householdFinance.save(owner, workspace, base);
      await this.repo.saveOperation({
        ...owner, operationId: key, deviceId: "household-finance-http",
        payloadHash: hash, entityType: ENTITY, entityId: id, action: kind, requestPayload: {},
        resultPayload: result, status: "accepted", createdAt: timestamp, updatedAt: timestamp,
      });
      return result;
    });
  }

  private async apply(owner: LightTickOwner, workspace: HouseholdWorkspace, kind: CommandKind,
    data: Record<string, unknown>, today: string, generatedId: string) {
    switch (kind) {
      case "account": return this.account(owner, workspace, data, today, generatedId);
      case "balance": return this.balance(workspace, data, today, generatedId);
      case "goal": return this.goal(workspace, data, generatedId);
      case "allocation": return this.allocation(owner, workspace, data, today);
      case "obligation": return this.obligation(workspace, data, today, generatedId);
      case "transfer": return this.transfer(workspace, data, today, generatedId);
      case "report": {
        keys(data, ["month", "flows_confirmed"]);
        if (data.flows_confirmed !== undefined && typeof data.flows_confirmed !== "boolean")
          fail(422, "请明确是否已核对投资入出金。");
        const month = monthOf(data.month);
        if (month > today.slice(0, 7)) fail(422, "只能盘点已开始的月份。");
        workspace.reports.push({ id: generatedId, ...await reportAt(this.repo, owner, workspace, today, month, data.flows_confirmed === true) });
        return generatedId;
      }
    }
  }

  private async account(owner: LightTickOwner, workspace: HouseholdWorkspace, data: Record<string, unknown>, today: string, generatedId: string) {
    keys(data, ["id", "name", "kind", "investment_account_id"]);
    const id = data.id === undefined ? generatedId : resourceId(data.id);
    const kind = choice(data.kind, ["asset", "liability", "investment"] as const);
    const prior = data.id === undefined ? undefined : existing(workspace.accounts, id);
    const investmentId = data.investment_account_id === undefined ? prior?.investment_account_id ?? null
      : data.investment_account_id === null ? null : resourceId(data.investment_account_id);
    if (prior && (prior.kind !== kind || prior.investment_account_id !== investmentId))
      fail(409, "账户类型和估值来源已有历史记录，不能直接换源。");
    if (investmentId) {
      if (kind !== "investment") fail(422, "只有投资账户可以连接投资账本。");
      const source = await this.repo.investments.account(owner, investmentId);
      if (!source || (!prior && source.archived)) fail(404, "找不到可用的本人投资账户。");
      if (workspace.accounts.some(row => row.id !== id && row.investment_account_id === investmentId))
        fail(409, "这个投资账户已纳入家庭盘点。");
    }
    upsert(workspace.accounts, { id, name: label(data.name), kind, investment_account_id: investmentId,
      created_on: prior?.created_on ?? today }, !!prior);
    return id;
  }

  private balance(workspace: HouseholdWorkspace, data: Record<string, unknown>, today: string, id: string) {
    keys(data, ["account_id", "date", "balance", "available", "available_on"]);
    const account = existing(workspace.accounts, resourceId(data.account_id));
    if (account.investment_account_id) fail(409, "该账户余额来自已保存的投资估值。");
    const date = businessDate(data.date), balance = amount(data.balance);
    const available = data.available == null ? null : amount(data.available);
    const availableOn = data.available_on == null ? null : businessDate(data.available_on);
    if (date > today || (availableOn !== null && (availableOn < date || available === null))
      || (available !== null && (account.kind === "liability" || new Money(available).gt(balance))))
      fail(422, "请核对余额日期及可用金额。");
    const conflicted = workspace.balances.find(row => row.id === id);
    if (conflicted) fail(409, "记录编号已存在。");
    workspace.balances.push({ id, account_id: account.id, date, balance, available, available_on: availableOn });
    return id;
  }

  private goal(workspace: HouseholdWorkspace, data: Record<string, unknown>, generatedId: string) {
    keys(data, ["id", "name", "amount", "due_date"]);
    const id = data.id === undefined ? generatedId : resourceId(data.id);
    const target = amount(data.amount, false);
    if (sum(workspace.allocations.filter(row => row.goal_id === id).map(row => row.amount)).gt(target))
      fail(409, "目标金额低于已预留金额。请先调整预留。");
    upsert(workspace.goals, { id, name: label(data.name), amount: target, due_date: businessDate(data.due_date) }, data.id !== undefined);
    return id;
  }

  private async allocation(owner: LightTickOwner, workspace: HouseholdWorkspace, data: Record<string, unknown>, today: string) {
    keys(data, ["account_id", "goal_id", "amount"]);
    const account = existing(workspace.accounts, resourceId(data.account_id));
    const goal = existing(workspace.goals, resourceId(data.goal_id));
    if (account.kind === "liability") fail(422, "负债账户不能为目标预留金额。");
    const value = amount(data.amount);
    const prior = workspace.allocations.find(row => row.account_id === account.id && row.goal_id === goal.id);
    const others = workspace.allocations.filter(row => row !== prior);
    if (new Money(value).gt(prior?.amount ?? 0)) {
      const view = (await accountsAt(this.repo, owner, { ...workspace, accounts: [account] }, today))[0];
      const accountTotal = sum(others.filter(row => row.account_id === account.id).map(row => row.amount)).plus(value);
      const goalTotal = sum(others.filter(row => row.goal_id === goal.id).map(row => row.amount)).plus(value);
      if (!view?.balance || accountTotal.gt(view.balance) || goalTotal.gt(goal.amount))
        fail(422, "预留金额超过已知余额或目标金额。");
    }
    workspace.allocations = new Money(value).isZero() ? others : [...others, { account_id: account.id, goal_id: goal.id, amount: value }];
    return goal.id;
  }

  private obligation(workspace: HouseholdWorkspace, data: Record<string, unknown>, today: string, generatedId: string) {
    keys(data, ["id", "name", "amount", "due_date", "direction", "status", "goal_id"]);
    const id = data.id === undefined ? generatedId : resourceId(data.id);
    const prior = data.id === undefined ? undefined : existing(workspace.obligations, id);
    const goal = data.goal_id == null ? null : existing(workspace.goals, resourceId(data.goal_id));
    const status = choice(data.status, ["planned", "confirmed", "settled"] as const);
    const row = { id, name: label(data.name), amount: amount(data.amount, false), due_date: businessDate(data.due_date),
      direction: choice(data.direction, ["incoming", "outgoing"] as const),
      status, goal_id: goal?.id ?? null,
      ...(status === "settled" ? { settled_on: prior?.settled_on ?? today } : {}) };
    upsert(workspace.obligations, row, data.id !== undefined);
    return id;
  }

  private transfer(workspace: HouseholdWorkspace, data: Record<string, unknown>, today: string, generatedId: string) {
    keys(data, ["id", "from_account_id", "to_account_id", "amount", "fee", "date", "status",
      "debit_observation_id", "destination_observation_id", "settled_on"]);
    const id = data.id === undefined ? generatedId : resourceId(data.id);
    const from = existing(workspace.accounts, resourceId(data.from_account_id));
    const to = existing(workspace.accounts, resourceId(data.to_account_id));
    const date = businessDate(data.date);
    const prior = data.id === undefined ? undefined : existing(workspace.transfers, id);
    if (date > today || from.id === to.id || from.kind === "liability" || to.kind === "liability")
      fail(422, "请核对转账日期和两个不同的资产账户。");
    if (prior && (prior.from_account_id !== from.id || prior.to_account_id !== to.id))
      fail(409, "原转账的两个账户不能变更。");
    const value = amount(data.amount, false), fee = amount(data.fee);
    const status = choice(data.status, ["pending", "settled"] as const);
    if (prior?.reconciliations?.length && (value !== prior.amount || fee !== prior.fee || date !== prior.date))
      fail(409, "已核对的转账金额、费用和扣款日期不可覆盖。");
    const settledOn = status === "settled"
      ? (data.settled_on === undefined ? prior?.settled_on ?? (prior ? today : date) : businessDate(data.settled_on))
      : undefined;
    if ((status === "pending" && data.settled_on !== undefined) || (settledOn && (settledOn < date || settledOn > today)))
      fail(422, "请核对实际到账日期。");
    const reconciliations = [...prior?.reconciliations ?? []];
    const debitId = data.debit_observation_id;
    const destinationId = data.destination_observation_id;
    if (debitId !== undefined || destinationId !== undefined) {
      if (debitId === undefined || destinationId === undefined) fail(422, "请同时选择转出和目标余额观测。");
      const debit = existing(workspace.balances, resourceId(debitId));
      const destination = existing(workspace.balances, resourceId(destinationId));
      const cutoff = debit.date;
      const latestOn = (accountId: string) => workspace.balances.findLast(row => row.account_id === accountId && row.date === cutoff);
      if (cutoff < date || cutoff !== destination.date || (settledOn && cutoff > settledOn) ||
          latestOn(from.id)?.id !== debit.id || latestOn(to.id)?.id !== destination.id)
        fail(422, "请选择相同截止日、分属对应账户的最新余额观测。");
      const index = reconciliations.findIndex(row => row.date === cutoff);
      const pair = { date: cutoff, debit_observation_id: debit.id, destination_observation_id: destination.id };
      if (index < 0) reconciliations.push(pair);
      else reconciliations[index] = pair;
    }
    if (settledOn && reconciliations.some(row => row.date > settledOn))
      fail(422, "实际到账日期早于已确认尚未到账的余额观测。");
    const latest = [...reconciliations].sort((a, b) => b.date.localeCompare(a.date))[0];
    upsert(workspace.transfers, { id, from_account_id: from.id, to_account_id: to.id, amount: value, fee, date, status,
      ...(settledOn ? { settled_on: settledOn } : {}),
      ...(latest ? { debit_observation_id: latest.debit_observation_id, destination_observation_id: latest.destination_observation_id, reconciliations } : {}),
    }, !!prior);
    return id;
  }
}
