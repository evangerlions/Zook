import type { BillingEnvironment } from "../../billing/billing-environment.ts";
import { ApplicationError } from "../../../shared/errors.ts";
import { rewardPoints } from "./invitation-config.ts";

export type CodeType = "friend" | "promotion";
export interface InvitationReportQuery {
  type: CodeType;
  search: string;
  offset: number;
  availableOnly?: boolean;
}
export interface PromotionInput {
  points: number;
  maxUses: number;
  note: string;
}
export interface CodeRow {
  code: string;
  owner: string | null;
  createdAt: string | null;
  createdBy: string | null;
  uses: number;
  maxUses: number | null;
  points: number | null;
  note: string | null;
  qualified: number;
  revokedAt: string | null;
  revokedBy: string | null;
}
export interface CodeReport {
  environment: BillingEnvironment;
  summary: { total: number; used: number; uses: number; qualified: number; remaining: number };
  items: CodeRow[];
}
export interface InvitationAdminStore {
  report(env: BillingEnvironment, query: InvitationReportQuery): Promise<CodeReport>;
  createPromotion(env: BillingEnvironment, input: PromotionInput, actor: string): Promise<string>;
  revokePromotion(env: BillingEnvironment, code: string, actor: string): Promise<void>;
}

export function promotionInput(body: Record<string, unknown>): PromotionInput {
  const { maxUses, note = "" } = body;
  if (
    typeof maxUses !== "number" ||
    !Number.isInteger(maxUses) ||
    maxUses < 1 ||
    maxUses > 2147483647 ||
    typeof note !== "string"
  ) {
    throw new ApplicationError(400, "REQ_INVALID_BODY", "Invalid maximum uses or note.");
  }
  return { points: rewardPoints(body.points), maxUses, note: note.trim() };
}
