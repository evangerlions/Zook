export interface LongerTerm {
  quoteId: string;
  productKey: "pro_quarterly" | "pro_yearly";
  amountMinor: number;
  creditMinor: number;
}
export interface UpgradeQuote {
  unusedPlusMinor?: number;
  /** Present only for a fresh term starting at payment. */
  creditMinor?: number;
  quoteId: string;
  productKey: AlipayProductKey;
  amountMinor: number;
  remainingHours: number;
  membershipExpiresAt: string;
  validUntil: string;
}

export type AlipayProductKey = "plus_monthly" | "plus_quarterly" | "plus_yearly" | "pro_monthly" | "pro_quarterly" | "pro_yearly";
export type AlipayPlatform = "android" | "web" | "windows";
export type AlipayDistribution = "china_android_store" | "direct_android" | "web" | "windows";
export interface AlipayCreateInput {
  upgradeQuoteId?: string;
  market?: import("./billing-market.ts").BillingMarket | null;
  productKey: AlipayProductKey;
  platform: AlipayPlatform;
  distribution: AlipayDistribution;
  idempotencyKey: string;
  checkoutMode?: "mobile_web" | "desktop_web";
}
export interface AlipayOrder extends AlipayCreateInput {
  upgrade?: UpgradeQuote & { plusOrderIds: string[] };
  upgradeBlocked?: boolean;
  orderId: string;
  appId: "ai_novel";
  userId: string;
  provider: "alipay";
  merchantAppId: string;
  /** Empty means the application's default signing merchant; no explicit override. */
  sellerId: string;
  environment: "sandbox" | "production";
  status: "pending" | "paid" | "closed" | "failed";
  amountMinor: number;
  currency: "CNY";
  createdAt: string;
  expiresAt: string;
  paidAt: string | null;
  providerTransactionId: string | null;
  membershipApplied: boolean;
  membershipExpiresAt: string | null;
  membershipStartsAt?: string | null;
  conflict: "provider_conflict" | null;
  accountDeletedAt: string | null;
  /** Internal scheduling hint; not part of the public order contract. */
  lastRecoveryAt?: string;
}
export type AlipayPublicOrder = Pick<AlipayOrder, "orderId" | "provider" | "environment" | "productKey" | "status" | "amountMinor" | "currency" | "createdAt" | "expiresAt" | "paidAt" | "membershipApplied" | "conflict">;
export type AlipayPayment = { type: "app"; orderString: string } | { type: "page"; url: string };
export interface AlipayGateway {
  payment(order: AlipayOrder): Promise<AlipayPayment>;
  /** Must reject unverified responses. Normalized keys retain Alipay snake_case. */
  query(orderId: string, signal?: AbortSignal): Promise<Record<string, unknown>>;
  /** Signed Alipay close response. Missing capability never authorizes local closure. */
  close?(orderId: string, signal?: AbortSignal): Promise<Record<string, unknown>>;
  verifyNotify(fields: Record<string, string>): Promise<boolean>;
}
export interface AlipayOptions {
  /** Testable per-query deadline; production defaults to 20 seconds. */
  queryTimeoutMs?: number;
  appId?: string;
  /** Optional merchant override and additional settlement check. */
  sellerId?: string;
  notifyUrl?: string;
  returnUrl?: string;
  environment?: "sandbox" | "production";
  privateKeyPath?: string;
  publicKeyPath?: string;
  gateway?: AlipayGateway;
  now?: () => Date;
}
export type AlipayEnvironmentOptions = Partial<Record<import("./billing-environment.ts").BillingEnvironment, Omit<AlipayOptions, "environment">>>;
