import type { BillingEnvironment } from "../../billing/billing-environment.ts";
import type { InvitationConfig } from "./invitation-config.ts";

import type { InvitationAdminStore } from "./invitation-admin.ts";

export interface InvitationGrant {
  id: string;
  recipient: string;
  points: number;
}

export interface InvitationStatus {
  code: string | null;
  completedTasks: number;
  earnedPoints: number;
  redeemed: boolean;
  redeemedNewUserPoints?: number;
  redeemedInviterPoints?: number;
  promptDismissed: boolean;
  paidPointsByTaskCount: Partial<Record<number, number>>;
}

export interface RedemptionRecord {
  code: string | null;
  points: number;
  redeemedAt: string;
}

export interface InvitationStore extends InvitationAdminStore {
  history(environment: BillingEnvironment, userId: string): Promise<RedemptionRecord[]>;
  status(environment: BillingEnvironment, userId: string, canShare: boolean): Promise<InvitationStatus>;
  dismiss(environment: BillingEnvironment, userId: string): Promise<void>;
  redeem(environment: BillingEnvironment, userId: string, code: string, config: InvitationConfig): Promise<boolean | { promotionPoints: number }>;
  qualify(environment: BillingEnvironment, userId: string, requestStartedAt: Date, config: InvitationConfig): Promise<boolean>;
  pending(environment: BillingEnvironment, userId: string): Promise<InvitationGrant[]>;
  delivered(environment: BillingEnvironment, grantId: string): Promise<void>;
}
