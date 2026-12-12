import type { LightTickOwner } from "../lighttick.types.ts";
import type { compareInvestment, InvestmentScenario } from "./investment-preview.ts";

export type AccountKind = "asset" | "liability" | "investment";
export interface HouseholdAccount {
  id: string;
  name: string;
  kind: AccountKind;
  investment_account_id: string | null;
  created_on: string;
}
export interface HouseholdBalance {
  id: string;
  account_id: string;
  date: string;
  balance: string;
  available: string | null;
  available_on: string | null;
}
export interface HouseholdGoal {
  id: string;
  name: string;
  amount: string;
  due_date: string;
}
export interface HouseholdAllocation {
  account_id: string;
  goal_id: string;
  amount: string;
}
export interface HouseholdObligation {
  id: string;
  name: string;
  amount: string;
  due_date: string;
  direction: "incoming" | "outgoing";
  status: "planned" | "confirmed" | "settled";
  goal_id: string | null;
  settled_on?: string;
}
export interface HouseholdTransferReconciliation {
  date: string;
  debit_observation_id: string;
  destination_observation_id: string;
}
export interface HouseholdTransfer {
  id: string;
  from_account_id: string;
  to_account_id: string;
  amount: string;
  fee: string;
  date: string;
  status: "pending" | "settled";
  settled_on?: string;
  debit_observation_id?: string;
  destination_observation_id?: string;
  reconciliations?: HouseholdTransferReconciliation[];
}
export interface HouseholdReportSource {
  account_id: string;
  source_id: string | null;
}
export interface HouseholdReport {
  id?: string;
  date: string;
  month: string;
  opening_net_assets: string | null;
  closing_net_assets: string | null;
  net_change: string | null;
  net_investment_flow: string | null;
  investment_profit: string | null;
  complete: boolean;
  opening_date?: string;
  opening_sources?: HouseholdReportSource[];
  closing_sources?: HouseholdReportSource[];
  scope_changed?: boolean;
  flows_confirmed?: boolean;
}
export interface HouseholdDecisionSnapshot {
  decision_id: string;
  decision_revision: number;
  preview_id: string;
  scenario: InvestmentScenario;
  comparison: ReturnType<typeof compareInvestment>;
  created_at: string;
}
export interface HouseholdWorkspace {
  revision: number;
  updated_at: string | null;
  accounts: HouseholdAccount[];
  balances: HouseholdBalance[];
  goals: HouseholdGoal[];
  allocations: HouseholdAllocation[];
  obligations: HouseholdObligation[];
  transfers: HouseholdTransfer[];
  reports: HouseholdReport[];
  decisions?: HouseholdDecisionSnapshot[];
}
export interface HouseholdHolding {
  instrument_id: string;
  name: string;
  kind?: "stock" | "etf" | "fund";
  market_value: string | null;
}
export interface HouseholdAccountView {
  id: string;
  name: string;
  kind: AccountKind;
  investment_account_id: string | null;
  balance: string | null;
  available: string | null;
  available_on: string | null;
  date: string | null;
  stale: boolean;
  holdings: HouseholdHolding[];
  observation_id?: string;
  valuation_id?: string | null;
  valuation_verified?: boolean;
  trading_cash?: string | null;
}
export interface HouseholdFinanceStore {
  get(owner: LightTickOwner): Promise<HouseholdWorkspace | undefined>;
  save(owner: LightTickOwner, workspace: HouseholdWorkspace, previousRevision: number): Promise<void>;
}
export function emptyHouseholdWorkspace(): HouseholdWorkspace {
  return { revision: 0, updated_at: null, accounts: [], balances: [], goals: [], allocations: [], obligations: [], transfers: [], reports: [], decisions: [] };
}
