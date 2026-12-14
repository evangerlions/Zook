import assert from "node:assert/strict";
import test from "node:test";
import { inBillingEnvironment } from "../../src/modules/billing/billing-environment.ts";
import type { AlipayGateway } from "../../src/modules/billing/alipay-models.ts";
import { fixture } from "../support/ainovel-alipay-fixture.ts";

const web = { platform: "web", distribution: "web", checkoutMode: "desktop_web" };
const missing = { code: "40004", sub_code: "ACQ.TRADE_NOT_EXIST" };
const trade = "202610040000000002";

async function setup(close: NonNullable<AlipayGateway["close"]>, query: AlipayGateway["query"] = async () => missing) {
  const gateway: AlipayGateway = {
    payment: async () => ({ type: "page", url: "https://example.test" }),
    verifyNotify: async fields => fields.sign === "test_valid", query, close,
  };
  const f = await fixture({ gateway });
  const createPlus = async (idempotencyKey: string) =>
    (await f.create({ ...web, productKey: "plus_monthly", idempotencyKey })).body.data.order.orderId;
  await f.notify(await createPlus("first_plus"));
  const abandoned = await createPlus("abandoned");
  const quote = async () => (await f.app.handle({ method: "GET", path: "/api/v1/ai_novel/billing/alipay/upgrade-quote",
    headers: f.headers, query: { platform: "web", distribution: "web" } })).body.data;
  const q = await quote();
  const upgrade = (id = q.quoteId) => f.create({ ...web, productKey: q.productKey, upgradeQuoteId: id, idempotencyKey: id });
  return { ...f, createPlus, abandoned, quote, upgrade };
}

test("preview and stale checkout leave renewals alone, valid upgrade closes each once", () => inBillingEnvironment("sandbox", async () => {
  const closed: string[] = [];
  const f = await setup(async id => {
    closed.push(id);
    return { code: "10000", out_trade_no: id, trade_no: trade };
  });
  const another = await f.createPlus("another_plus");
  assert.equal((await f.upgrade("0".repeat(64))).statusCode, 409);
  assert.deepEqual(closed, []);
  const result = await f.upgrade();
  assert.equal(result.statusCode, 200);
  assert.deepEqual(closed.sort(), [f.abandoned, another].sort());
  assert.equal((await f.upgrade()).body.data.order.orderId, result.body.data.order.orderId);
  assert.equal(closed.length, 2);
  await f.notify(f.abandoned, { trade_status: "WAIT_BUYER_PAY", trade_no: trade });
  assert.equal((await f.database.findAiNovelAlipayOrder(f.abandoned))?.status, "closed");
  await f.close();
}));

for (const [name, reply] of Object.entries({ missing, mismatch: { code: "10000", out_trade_no: "other" }, timeout: null })) {
  test("unconfirmed closure stays pending: " + name, () => inBillingEnvironment("sandbox", async () => {
    const f = await setup(async () => { if (!reply) throw Error("timeout"); return reply; });
    assert.equal((await f.upgrade()).body.code, "BILLING_UPGRADE_PENDING");
    assert.equal((await f.database.findAiNovelAlipayOrder(f.abandoned))?.status, "pending");
    await f.close();
  }));
}

test("payment wins a close race and invalidates the old price", () => inBillingEnvironment("sandbox", async () => {
  const f = await setup(async () => ({ code: "40004", sub_code: "ACQ.TRADE_STATUS_ERROR" }),
    async id => ({ code: "10000", out_trade_no: id, trade_no: trade, trade_status: "TRADE_SUCCESS",
      total_amount: "38.00", send_pay_date: "2026-10-04 18:00:00" }));
  assert.equal((await f.upgrade()).statusCode, 409);
  assert.equal((await f.database.findAiNovelAlipayOrder(f.abandoned))?.status, "paid");
  assert.equal((await f.quote()).amountMinor, 10000);
  await f.close();
}));

test("a new renewal during closure blocks checkout without cancelling the new order", () => inBillingEnvironment("sandbox", async () => {
  let next = "";
  const f = await setup(async id => {
    next = await f.createPlus("new_concurrent_renewal");
    return { code: "10000", out_trade_no: id, trade_no: trade };
  });
  assert.equal((await f.upgrade()).body.code, "BILLING_UPGRADE_PENDING");
  assert.equal((await f.database.findAiNovelAlipayOrder(next))?.status, "pending");
  await f.close();
}));

test("a failed close can recover through verified TRADE_CLOSED", () => inBillingEnvironment("sandbox", async () => {
  const f = await setup(async () => { throw Error("connection lost"); },
    async id => ({ code: "10000", out_trade_no: id, trade_no: trade, trade_status: "TRADE_CLOSED", total_amount: "38.00" }));
  assert.equal((await f.upgrade()).statusCode, 200);
  assert.equal((await f.database.findAiNovelAlipayOrder(f.abandoned))?.status, "closed");
  await f.close();
}));
