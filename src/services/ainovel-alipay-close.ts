import type { StructuredLogger } from "../infrastructure/logging/pino-logger.module.ts";
import type { ApplicationDatabase } from "../infrastructure/database/application-database.ts";
import type { AlipayGateway, AlipayOptions, AlipayOrder } from "../modules/billing/alipay-models.ts";
import { providerQuery } from "../modules/billing/provider-query.ts";
import { commitAlipayOrder } from "./ainovel-alipay-confirmation.ts";
import { sameMerchant } from "./ainovel-alipay-membership-sync.ts";

/** Only an exact, verified close acknowledgement can retire an unexpired checkout.
 * All ambiguous outcomes (including a concurrent payment) go through normal sync. */
export async function closePlusRenewals(database: ApplicationDatabase, options: AlipayOptions,
  gateway: AlipayGateway, renewals: AlipayOrder[], now: () => Date, logger: StructuredLogger): Promise<string[]> {
  const close: AlipayGateway["close"] = gateway.close?.bind(gateway);
  const unresolved: string[] = [];
  for (const order of renewals) {
    if (!sameMerchant(order, options) || !close) continue;
    const reply = await providerQuery(signal => close(order.orderId, signal), undefined, options.queryTimeoutMs)
      .catch(() => undefined);
    if (reply?.code !== "10000" || reply.out_trade_no !== order.orderId ||
        (order.providerTransactionId && reply.trade_no !== order.providerTransactionId)) {
      unresolved.push(order.orderId);
      continue;
    }
    await commitAlipayOrder(database, { ...order, status: "closed" }, now(), logger);
  }
  return unresolved;
}
