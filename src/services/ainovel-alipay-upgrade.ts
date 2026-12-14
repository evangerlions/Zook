import { addMembershipPeriod } from "../modules/billing/alipay-policy.ts";
import type { LongerTerm } from "../modules/billing/alipay-models.ts";
import { createHash } from "node:crypto";
import type { ApplicationDatabase } from "../infrastructure/database/application-database.ts";
import type { AlipayOrder, AlipayProductKey, UpgradeQuote, AlipayCreateInput } from "../modules/billing/alipay-models.ts";
import { MAX_ALIPAY_PRICE_MINOR, type AlipayPrices } from "../modules/billing/ainovel-alipay-pricing.ts";
import { ApplicationError } from "../shared/errors.ts";
import { userAlipayOrders } from "./ainovel-alipay-entitlements.ts";
import { readAlipayMembership } from "./ainovel-alipay-projection.ts";

const hour = 3_600_000;
const proKeys = { plus_monthly: "pro_monthly", plus_quarterly: "pro_quarterly", plus_yearly: "pro_yearly" } as const;
function unavailable(): never {
  throw new ApplicationError(409, "BILLING_UPGRADE_UNAVAILABLE", "Refresh your membership before upgrading.");
}

// Only authorize new payment credentials. Paid and expired retries remain readable.
export async function checkCheckoutAccess(db: ApplicationDatabase, user: string, product: AlipayProductKey,
  now: Date, pending?: AlipayOrder) {
  if (!product.startsWith("plus_") && !pending?.upgrade) return;
  const member = await readAlipayMembership(db, user, now);
  if (product.startsWith("plus_") && member?.source === "alipay" && member.active && member.tier === "pro") unavailable();
  if (!pending?.upgrade) return;
  if (!member?.active || member.source !== "alipay" || member.tier !== "plus" ||
      member.expiresAt !== pending.upgrade.membershipExpiresAt) unavailable();
  await checkCreditSources(db, pending.upgrade, user);
}

// Refunds leave the original payment recorded, but revoke its applied entitlement.
async function checkCreditSources(db: ApplicationDatabase, upgrade: NonNullable<AlipayOrder["upgrade"]>, user: string) {
  for (const id of upgrade.plusOrderIds) {
    const source = await db.findAiNovelAlipayOrder(id);
    if (!source?.membershipApplied || source.userId !== user || source.status !== "paid" || source.accountDeletedAt) unavailable();
  }
}

export async function quoteUpgrade(db: ApplicationDatabase, user: string, now: Date, prices: AlipayPrices, includeLonger = false): Promise<UpgradeQuote & { plusOrderIds: string[]; longerTerms?: LongerTerm[] }> {
  const membership = await readAlipayMembership(db, user, now);
  if (!membership?.active || membership.source !== "alipay" || membership.tier !== "plus" ||
      !membership.expiresAt || membership.accountDeletedAt) unavailable();
  const orders: AlipayOrder[] = [];
  const pastUpgrades: string[] = [];
  for await (const order of userAlipayOrders(db, user, now.toISOString())) {
    if (order.upgrade && order.status !== "pending") pastUpgrades.push(order.orderId);
    if (order.status === "pending") {
      // An unpurchased renewal contributes nothing to a read-only price preview.
      if (isPlusRenewal(order)) continue;
      if (order.upgrade && order.expiresAt > now.toISOString() &&
          order.upgrade.membershipExpiresAt === membership.expiresAt) {
        if (order.upgrade.creditMinor !== undefined && !includeLonger) pendingUpgrade();
        await checkCreditSources(db, order.upgrade, user);
        return { ...order.upgrade, validUntil: order.expiresAt };
      }
      pendingUpgrade();
    }
    if (order.status === "paid" && order.membershipApplied && !order.accountDeletedAt &&
        order.membershipExpiresAt && order.membershipExpiresAt > now.toISOString()) orders.push(order);
  }
  const base = priceUpgrade(orders, membership.expiresAt, now, prices, pastUpgrades);
  if (!includeLonger) return base;
  return { ...base, longerTerms: longerTerms(base, now, prices) };
}

export function priceUpgrade(orders: AlipayOrder[], expiry: string, now: Date, prices: AlipayPrices, history: string[] = []): UpgradeQuote & { plusOrderIds: string[]; unusedPlusMinor: number } {
  const time = now.getTime();
  let cursor = time;
  let total = 0;
  let unusedPlus = 0;
  let productKey: AlipayProductKey | undefined;
  const ids: string[] = [];
  for (const order of orders.sort((a,b) => a.membershipExpiresAt!.localeCompare(b.membershipExpiresAt!))) {
    if (!order.membershipStartsAt || !order.membershipExpiresAt || !(order.productKey in proKeys)) unavailable();
    const start = Date.parse(order.membershipStartsAt);
    const end = Date.parse(order.membershipExpiresAt);
    if (start > cursor || end <= cursor || (productKey && start !== cursor)) unavailable();
    const target = proKeys[order.productKey as keyof typeof proKeys];
    productKey ??= target;
    const difference = prices[target] - order.amountMinor;
    if (difference <= 0) unavailable();
    const unusedHours = Math.ceil((end - cursor) / hour);
    const periodHours = Math.ceil((end - start) / hour);
    total += difference * unusedHours / periodHours;
    unusedPlus += order.amountMinor * unusedHours / periodHours;
    cursor = end;
    ids.push(order.orderId);
  }
  const amountMinor = Math.round(total);
  if (!productKey || cursor !== Date.parse(expiry) || !Number.isSafeInteger(amountMinor) ||
      amountMinor < 1 || amountMinor > MAX_ALIPAY_PRICE_MINOR) unavailable();
  const remainingHours = Math.ceil((cursor - time) / hour);
  const validUntil = new Date(cursor - (remainingHours - 1) * hour).toISOString();
  const quoteId = createHash("sha256").update(JSON.stringify([history.sort(), ids, productKey, amountMinor, expiry, remainingHours])).digest("hex");
  return { plusOrderIds: ids, unusedPlusMinor: Math.round(unusedPlus), quoteId, productKey, amountMinor, remainingHours, membershipExpiresAt: expiry, validUntil };
}

// A longer purchase replaces all unused Plus time, including prepaid renewals.
// Never trade a longer prepaid balance for a shorter entitlement.
function longerTerms(base: ReturnType<typeof priceUpgrade>, now: Date, prices: AlipayPrices): LongerTerm[] {
  const creditMinor = base.unusedPlusMinor;
  const options: LongerTerm[] = [];
  for (const productKey of ["pro_quarterly", "pro_yearly"] as const) {
    if (base.productKey === "pro_yearly" || productKey === base.productKey ||
        addMembershipPeriod(now, productKey) < base.membershipExpiresAt) continue;
    const amountMinor = prices[productKey] - creditMinor;
    if (amountMinor <= 0) continue;
    const quoteId = createHash("sha256").update(JSON.stringify([base.quoteId, productKey, creditMinor, amountMinor])).digest("hex");
    options.push({ productKey, amountMinor, creditMinor, quoteId });
  }
  return options;
}

function isPlusRenewal(order: AlipayOrder) {
  return !order.upgrade && order.productKey.startsWith("plus_");
}

export function pendingUpgrade(): never {
  throw new ApplicationError(409, "BILLING_UPGRADE_PENDING", "Verify pending Alipay orders first.");
}

// The caller already handled same-key retries under the checkout lock.
// A local timeout alone cannot rule out a delayed paid notification.
export async function checkUpgrade(db: ApplicationDatabase, user: string, now: Date, prices: AlipayPrices,
  input: AlipayCreateInput) {
  const renewals: AlipayOrder[] = [];
  for await (const order of userAlipayOrders(db, user, now.toISOString())) {
    if (order.status !== "pending") continue;
    if (order.upgrade) pendingUpgrade();
    if (!input.upgradeQuoteId) continue;
    if (!isPlusRenewal(order) || order.accountDeletedAt) pendingUpgrade();
    renewals.push(order);
  }
  if (!input.upgradeQuoteId) return { upgrade: undefined };
  const { longerTerms, ...base } = await quoteUpgrade(db, user, now, prices, true);
  const option = longerTerms?.find(term => term.productKey === input.productKey);
  const quote = option ? { ...base, ...option } : base;
  if (quote.productKey !== input.productKey || quote.quoteId !== input.upgradeQuoteId) unavailable();
  return renewals.length ? { renewals } : { upgrade: quote };
}
