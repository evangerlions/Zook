import assert from "node:assert/strict";
import test from "node:test";
import { inBillingEnvironment } from "../../src/modules/billing/billing-environment.ts";
import { fixture, NOW } from "../support/ainovel-alipay-fixture.ts";

const channel = { platform: "android", distribution: "direct_android" };
const payment = { total_amount: "560.00", trade_no: "202610040000000002", gmt_payment: "2026-10-04 18:00:02" };

async function checkout() {
  let now = NOW;
  const f = await fixture({ now: () => now });
  const plusId = (await f.create()).body.data.order.orderId;
  await f.notify(plusId);
  const quote = () => f.app.handle({ method: "GET", path: "/api/v1/ai_novel/billing/alipay/upgrade-quote",
    headers: f.headers, query: { ...channel, includeLonger: "true" } });
  const year = (await quote()).body.data.longerTerms.find(term => term.productKey === "pro_yearly");
  const retry = () => f.create({ ...channel, productKey: year.productKey, upgradeQuoteId: year.quoteId, idempotencyKey: year.quoteId });
  const id = (await retry()).body.data.order.orderId;
  now = new Date(NOW.getTime() + 3000);
  const refund = async (time = "2026-10-04 18:00:01") => {
    const result = await f.notify(plusId, { trade_status: "TRADE_CLOSED", refund_fee: "38.00",
      gmt_refund: time, notify_id: "refund_plus" });
    assert.equal(result.rawBody, "success");
  };
  return { ...f, id, retry, refund, quote, setNow: (value: Date) => { now = value; } };
}

test("refunded Plus cannot finance a pending upgrade replay", () => inBillingEnvironment("sandbox", async () => {
  const f = await checkout();
  await f.refund();
  assert.equal((await f.quote()).statusCode, 409);
  assert.equal((await f.retry()).statusCode, 409);
}));

test("active Alipay Pro blocks legacy Plus checkout until expiry but permits Pro renewal", () => inBillingEnvironment("sandbox", async () => {
  const f = await checkout();
  await f.notify(f.id, payment);
  const plus = () => f.create({ ...channel, productKey: "plus_monthly", idempotencyKey: "after_active_pro" });
  assert.equal((await plus()).statusCode, 409);
  assert.equal((await f.retry()).body.data.order.status, "paid");
  assert.equal((await f.create({ ...channel, productKey: "pro_monthly", idempotencyKey: "renew_active_pro" })).statusCode, 200);
  f.setNow(new Date("2027-10-04T10:00:02Z"));
  assert.equal((await plus()).statusCode, 200);
}));

for (const refundFirst of [true, false]) {
  test(`paid upgrade logs once when Plus refund arrives ${refundFirst ? "before" : "after"} payment notification`, () =>
    inBillingEnvironment("sandbox", async () => {
      const f = await checkout();
      const refundTime = refundFirst ? "2026-10-04 18:00:01" : "2026-10-04 18:00:03";
      if (refundFirst) await f.refund(refundTime);
      assert.equal((await f.notify(f.id, payment)).rawBody, "success");
      if (!refundFirst) await f.refund(refundTime);
      await f.notify(f.id, payment);
      await f.refund(refundTime);
      const order = await f.database.findAiNovelAlipayOrder(f.id);
      assert.equal(order?.status, "paid");
      assert.equal(order?.upgradeBlocked, true);
      assert.equal(order?.membershipApplied, false);
      const errors = f.logger.records.filter(r => r.level === "error" && r.orderId === f.id);
      assert.equal(errors.length, 1);
      assert.equal(errors[0].failureReason, "upgrade_credit_unavailable");
      assert.equal(errors[0].amountMinor, 56000);
      assert.equal(errors[0].userId, "user_alice");
      assert.equal(errors[0].environment, "sandbox");
      assert.deepEqual(errors[0].plusOrderIds, order?.upgrade?.plusOrderIds);
    }));
}

test("pending Plus retry cannot issue new credentials after a regular Pro purchase", () => inBillingEnvironment("sandbox", async () => {
  const f = await fixture();
  const plus = (await f.create()).body.data.order;
  const pro = await f.create({ ...channel, productKey: "pro_monthly", idempotencyKey: "regular_pro" });
  await f.notify(pro.body.data.order.orderId, { total_amount: "88.00" });
  assert.equal((await f.create()).statusCode, 409);
  assert.equal((await f.database.findAiNovelAlipayOrder(plus.orderId))?.status, "pending");
}));
