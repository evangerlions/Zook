import type { StructuredLogger } from "../infrastructure/logging/pino-logger.module.ts";
import type { ApplicationDatabase } from "../infrastructure/database/application-database.ts";
import type { AlipayOrder } from "../modules/billing/alipay-models.ts";
import { billingEnvironment } from "../modules/billing/billing-environment.ts";
import { addMembershipPeriod, membershipConflict } from "../modules/billing/alipay-policy.ts";
import { anchorMembershipCredits } from "../modules/billing/billing-credit-window.ts";
import { alipayTransaction, readAlipayMembership } from "./ainovel-alipay-projection.ts";

export async function* userAlipayOrders(database: ApplicationDatabase, userId: string, before: string) {
  let after: string | undefined;
  for (;;) {
    const page = await database.listAiNovelAlipayOrders(userId, { before, after, limit: 20 });
    for (const order of page) yield order;
    if (page.length < 20) return;
    after = page.at(-1)!.orderId;
  }
}
/** Called only inside the canonical settlement transaction. Never contacts a provider. */
export async function rebuildAlipayEntitlements(database: ApplicationDatabase, userId: string, now: Date, logger: StructuredLogger | undefined) {
  const account = await database.findAppUser("ai_novel", userId);
  const current = await database.findAiNovelBillingMembership("ai_novel", userId);
  const transactions = (await database.listAiNovelBillingTransactions("ai_novel", userId))
    .filter(t => t.isSandbox === (billingEnvironment() === "sandbox"));
  const revoked = new Set(transactions.filter(t => t.status === "refunded" || t.status === "revoked").map(t => t.providerTransactionId));
  const paid: AlipayOrder[] = [];
  for await (const order of userAlipayOrders(database, userId, now.toISOString())) {
    if (order.status === "paid" && order.paidAt) paid.push(order);
  }
  paid.sort((a,b) => a.paidAt!.localeCompare(b.paidAt!) || Number(!!a.upgrade) - Number(!!b.upgrade) || a.orderId.localeCompare(b.orderId));
  const plusExpiry = new Map<string, string>();
  const ends = new Map<string, string>();
  for (const order of paid) {
    const previous = JSON.stringify(order);
    const deleted = !account || account.status === "DELETED" || !!current?.accountDeletedAt || !!order.accountDeletedAt;
    if (deleted) order.accountDeletedAt ??= account?.updatedAt ?? now.toISOString();
    // An existing authorized payment stays authorized even after provider configuration changes.
    const conflict = order.membershipApplied ? null : membershipConflict(current, order.productKey, now);
    order.conflict = conflict;
    const tier = order.productKey.split("_")[0];
    const start = new Date(Math.max(Date.parse(order.paidAt!), Date.parse(ends.get(tier) ?? order.paidAt!)));
    const upgradeEnd = order.upgrade && upgradeExpiry(order, plusExpiry, start);
    if (order.upgrade) {
      const blocked = !upgradeEnd || upgradeEnd <= start.toISOString();
      if (blocked && !order.upgradeBlocked && !deleted && !revoked.has(order.orderId)) {
        logger?.error("Alipay paid upgrade blocked", {
          appId: "ai_novel", provider: "alipay", environment: order.environment, userId,
          orderId: order.orderId, productKey: order.productKey, amountMinor: order.amountMinor,
          plusOrderIds: order.upgrade.plusOrderIds, failureReason: "upgrade_credit_unavailable",
        });
      }
      order.upgradeBlocked = blocked;
    }
    if (deleted || revoked.has(order.orderId) || conflict || order.upgradeBlocked) {
      order.membershipApplied = false;
      order.membershipStartsAt = null;
      order.membershipExpiresAt = null;
    } else {
      order.membershipStartsAt = start.toISOString();
      order.membershipExpiresAt = upgradeEnd ?? addMembershipPeriod(start, order.productKey);
      if (tier === "plus") plusExpiry.set(order.orderId, order.membershipExpiresAt);
      order.membershipApplied = true;
      ends.set(tier, order.membershipExpiresAt);
    }
    if (JSON.stringify(order) !== previous) await database.saveAiNovelAlipayOrder(order);
    if (!revoked.has(order.orderId)) await database.upsertAiNovelBillingTransaction(alipayTransaction(order, now.toISOString()));
  }
  if (current?.accountDeletedAt || (current?.source !== "alipay" && current?.active && current.expiresAt && current.expiresAt > now.toISOString())) return;
  if ((!current || current.source !== "alipay") && paid.some(o => o.membershipApplied)) {
    const last = paid.filter(o => o.membershipApplied).at(-1)!;
    await database.upsertAiNovelBillingMembership({ appId: "ai_novel", userId, source: "alipay", active: false,
      state: "expired", tier: null, planKey: null, expiresAt: last.membershipExpiresAt,
      autoRenew: false, managementUrl: null, lastSyncedAt: now.toISOString(), accountDeletedAt: null });
  }
  const local = await readAlipayMembership(database, userId, now, true);
  if (!local) return;
  const merged = (await database.listAiNovelBillingTransactions("ai_novel", userId)).filter(t => t.isSandbox === (billingEnvironment() === "sandbox"));
  await database.upsertAiNovelBillingMembership(anchorMembershipCredits(current, { ...local, lastSyncedAt: now.toISOString() }, merged));
}

function upgradeExpiry(order: AlipayOrder, ends: Map<string, string>, start: Date) {
  const upgrade = order.upgrade!;
  const end = survivingExpiry(upgrade, ends);
  if (upgrade.creditMinor === undefined) return end;
  // The full new term requires every payment used for the credit.
  if (end !== upgrade.membershipExpiresAt || !upgrade.plusOrderIds.every(id => ends.has(id)) ||
      start.toISOString() >= end) return undefined;
  return addMembershipPeriod(start, order.productKey);
}

// Rebuild only the Plus orders that were actually upgraded. Refunding one
// renewal must not erase the upgrade on other, still-paid periods.
function survivingExpiry(upgrade: NonNullable<AlipayOrder["upgrade"]>, ends: Map<string, string>) {
  const last = upgrade.plusOrderIds.map(id => ends.get(id)).filter(Boolean).sort().at(-1);
  return last && last > upgrade.membershipExpiresAt ? upgrade.membershipExpiresAt : last;
}
