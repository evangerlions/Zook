import { fixture, ORDERS, NOTIFY, NOW } from "../support/ainovel-alipay-fixture.ts";
import assert from "node:assert/strict";
import baseTest from "node:test";
import { inBillingEnvironment } from "../../src/modules/billing/billing-environment.ts";
const test = (name: string, work: () => unknown) => baseTest(name, () => inBillingEnvironment("sandbox", work));
const productionTest = baseTest;
import { createServer } from "node:http";
import { readRequestBody } from "../../src/infrastructure/http/request-body.ts";
import { encodeHttpResponseBody } from "../../src/infrastructure/http/response-body.ts";
import { AiNovelBillingAdminService } from "../../src/services/ainovel-billing-admin.service.ts";
import type { AlipayGateway } from "../../src/modules/billing/alipay-models.ts";
import { fixtureFetcher, snapshot } from "../support/revenuecat-v2-fixtures.ts";
import { AiNovelBillingService } from "../../src/services/ainovel-billing.service.ts";

test("waiting for Alipay checkout does not lock the purchaser account", async () => {
  let signalCheckout!: () => void;
  let releaseCheckout!: () => void;
  const reached = new Promise<void>(resolve => { signalCheckout = resolve; });
  const resume = new Promise<void>(resolve => { releaseCheckout = resolve; });
  const f = await fixture({ gateway: { payment: async () => {
    signalCheckout();
    await resume;
    return { type: "app", orderString: "fixture" };
  } } });
  const pending = f.create();
  let timer: NodeJS.Timeout | undefined;
  try {
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("checkout held the account lock")), 3000);
    });
    await Promise.race([reached, deadline]);
    await Promise.race([f.database.withAiNovelAccounts(["user_alice"], async () => {
      assert.equal((await f.database.findAppUser("ai_novel", "user_alice"))?.status, "ACTIVE");
    }), deadline]);
  } finally {
    clearTimeout(timer);
    releaseCheckout();
    await pending;
    await f.close();
  }
  assert.equal((await pending).statusCode, 200);
});

test("Alipay authenticated routes persist pending and replay owned idempotency without duplicate orders", async () => {
  const f = await fixture(); const first = await f.create(); const id = first.body.data.order.orderId;
  assert.equal(first.statusCode, 200); assert.equal(first.body.data.order.environment, "sandbox");
  assert.match(id, /^ow_and_a01_user_a_[a-f0-9]{16}$/);
  assert.equal(first.body.data.payment.type, "app");
  assert.equal((await f.create()).body.data.order.orderId, id);
  assert.equal((await f.create({ productKey: "pro_monthly", platform: "android", distribution: "direct_android", idempotencyKey: "test_key_0001" })).statusCode, 409);
  const admin = new AiNovelBillingAdminService(f.database);
  const list = await admin.listOrders({ provider: "alipay", status: "pending", distribution: "direct_android", checkoutId: id });
  assert.equal(list.items.length, 1); assert.equal(list.items[0].paymentStatus, "pending");
  assert.equal((await admin.listOrders({ status: "provider_paid" })).items.length, 0);
});

test("checkout display is localized without changing owned order money or idempotency", async () => {
  const f = await fixture();
  await f.database.upsertAppConfig({ id: "checkout_display", appId: "ai_novel", configKey: "ai_novel.billing_benefits",
    configValue: JSON.stringify({ products: { plus_monthly: { displayName: { "en-US": "Server product" } } },
      checkoutDisplay: { hint: { "en-US": "Server hint" }, amountText: { "en-US": "not money" } } }), updatedAt: NOW.toISOString() });
  const first = await f.create();
  assert.equal(first.statusCode, 200);
  assert.equal(first.body.data.display.productName, "Server product");
  assert.equal(first.body.data.display.hint, "Server hint");
  assert.equal(first.body.data.display.amountText, "¥38.00");
  assert.equal(first.body.data.order.amountMinor, 3800);
  assert.equal((await f.create()).body.data.order.orderId, first.body.data.order.orderId);
});

test("invalid optional display never blocks new orders or owned idempotent replay", async () => {
  const f = await fixture();
  const first = await f.create();
  const id = first.body.data.order.orderId;
  const values = [
    '{"display":{"title":"Membership"},"checkoutDisplay":{"hint":{"en-US":"Valid hint"}}}',
    '{"checkoutDisplay":{"title":123,"hint":false,"waiting":{"en-US":"Still waiting"}},"products":{"plus_monthly":{"displayName":[]}}}',
    '{broken json', 'null', '[]',
  ];
  for (const configValue of values) {
    await f.database.upsertAppConfig({ id: "invalid_checkout_display", appId: "ai_novel", configKey: "ai_novel.billing_benefits",
      configValue, updatedAt: NOW.toISOString() });
    const replay = await f.create();
    assert.equal(replay.statusCode, 200, configValue);
    assert.equal(replay.body.data.order.orderId, id);
    assert.equal(replay.body.data.order.amountMinor, 3800);
    if (configValue === values[0]) assert.equal(replay.body.data.display.hint, "Valid hint");
    else assert.equal(replay.body.data.display.title, null);
    if (configValue === values[1]) {
      assert.equal(replay.body.data.display.hint, null);
      assert.equal(replay.body.data.display.productName, null);
      assert.equal(replay.body.data.display.waiting, "Still waiting");
    }
    const fresh = await f.create({ productKey: "plus_monthly", platform: "android", distribution: "direct_android",
      idempotencyKey: `new_display_fallback_${values.indexOf(configValue)}` });
    assert.equal(fresh.statusCode, 200, configValue);
    assert.notEqual(fresh.body.data.order.orderId, id);
    assert.equal(fresh.body.data.order.amountMinor, 3800);
  }
});

test("legacy alp orders remain queryable and settle without rewriting their IDs", async () => {
  const f = await fixture(); const id = (await f.create()).body.data.order.orderId;
  const original = (await f.database.findAiNovelAlipayOrder(id))!;
  const legacyId = `alp_${"d".repeat(32)}`;
  await f.database.saveAiNovelAlipayOrder({ ...original, orderId: legacyId, idempotencyKey: "legacy_order_intent" });
  assert.equal((await f.query(legacyId)).body.data.order.orderId, legacyId);
  assert.equal((await f.notify(legacyId)).rawBody, "success");
  assert.equal((await f.query(legacyId)).body.data.order.membershipApplied, true);
  assert.equal((await f.query(`xx_${"d".repeat(32)}`)).statusCode, 404);
});

test("Alipay signed query and duplicate notify converge once; query needs no app_id response", async () => {
  const f = await fixture(); const id = (await f.create()).body.data.order.orderId;
  const fields = f.fields(id); const { app_id, seller_id, sign, sign_type, ...query } = fields;
  f.setResponse({ ...query, code: "10000", send_pay_date: fields.gmt_payment });
  assert.equal((await f.query(id)).body.data.order.membershipApplied, true);
  const before = await f.database.findAiNovelBillingMembership("ai_novel", "user_alice");
  assert.equal(before!.creditWindowAnchorAt, "2026-10-04T10:00:00.000Z");
  assert.equal((await f.notify(id)).rawBody, "success"); assert.equal((await f.notify(id)).rawBody, "success");
  assert.equal((await f.database.findAiNovelBillingMembership("ai_novel", "user_alice"))!.expiresAt, before!.expiresAt);
  assert.equal((await f.database.findAiNovelBillingMembership("ai_novel", "user_alice"))!.creditWindowAnchorAt, before!.creditWindowAnchorAt);
  assert.equal((await f.database.listAiNovelBillingTransactions("ai_novel", "user_alice")).length, 1);
  assert.equal((await f.create()).body.data.payment, null);
});

test("Alipay rejects signatures, app/seller/amount/order drift and duplicate form fields", async () => {
  const f = await fixture(); const id = (await f.create()).body.data.order.orderId;
  for (const extra of [{ sign: "invalid" }, { app_id: "other" }, { seller_id: "other" }, { total_amount: "0.01" }, { trade_status: "UNKNOWN" }]) {
    assert.notEqual((await f.notify(id, extra)).statusCode, 200);
  }
  const duplicate = await f.app.handle({ method: "POST", path: NOTIFY, headers: { "content-type": "application/x-www-form-urlencoded" }, body: Buffer.from(new URLSearchParams(f.fields(id)).toString() + "&total_amount=38.00") });
  assert.equal(duplicate.statusCode, 400);
  assert.equal((await f.query(id)).body.data.order.membershipApplied, false);
  assert.equal((await f.notify(id)).statusCode, 200);
  assert.equal((await f.notify(id, { trade_no: "202610040000000002" })).statusCode, 400);
});

test("Alipay query rejects unverified/unavailable and mismatched order evidence without grants", async () => {
  const f = await fixture(); const id = (await f.create()).body.data.order.orderId;
  f.setResponse({ ...f.fields("alp_" + "0".repeat(32)), code: "10000" });
  const result = await f.query(id); assert.equal(result.body.data.syncStatus, "pending"); assert.equal(result.body.data.order.membershipApplied, false);
  const otherToken = f.services.tokenService.issueAccessToken("user_bob", "ai_novel");
  assert.equal((await f.app.handle({ method: "GET", path: `${ORDERS}/${id}`, headers: { ...f.headers, authorization: `Bearer ${otherToken}` } })).statusCode, 404);
});

test("Alipay highest-tier access grants lower tier independently; late CLOSED cannot undo payment", async () => {
  const f = await fixture(); const plus = (await f.create()).body.data.order.orderId; await f.notify(plus);
  const pro = (await f.create({ productKey: "pro_monthly", platform: "web", distribution: "web", checkoutMode: "desktop_web", idempotencyKey: "test_key_0002" })).body.data.order.orderId;
  await f.notify(pro, { total_amount: "88.00", trade_no: "202610040000000002" });
  assert.equal((await f.query(plus)).body.data.membership.tier, "pro");
  assert.equal((await f.query(plus)).body.data.order.membershipApplied, true);
  await f.notify(plus, { trade_status: "TRADE_CLOSED" });
  assert.equal((await f.query(plus)).body.data.order.status, "paid");
});

test("Alipay soft deletion retains late financial payment but never grants deleted account", async () => {
  const f = await fixture(); const id = (await f.create()).body.data.order.orderId;
  await f.database.softDeleteAiNovelBillingAccount("ai_novel", "user_alice", NOW.toISOString());
  await f.notify(id);
  const order = await f.database.findAiNovelAlipayOrder(id); assert.equal(order!.status, "paid"); assert.equal(order!.membershipApplied, false);
  const tx = (await f.database.listAiNovelBillingTransactions("ai_novel", "user_alice"))[0]; assert.equal(tx.amountMinor, 3800); assert.ok(tx.accountDeletedAt);
});

test("Alipay full refund falls back to the remaining order and survives concurrent replay", async () => {
  const f = await fixture();
  const plus = (await f.create()).body.data.order.orderId;
  await f.notify(plus);
  const pro = (await f.create({ productKey: "pro_monthly", platform: "android",
    distribution: "direct_android", idempotencyKey: "refund_test_pro" })).body.data.order.orderId;
  const payment = { total_amount: "88.00", trade_no: "202610040000000002" };
  await f.notify(pro, payment);
  const refund = { ...payment, trade_status: "TRADE_CLOSED", refund_fee: "88.00",
    gmt_refund: "2026-10-04 18:00:00.320", notify_id: "refund_pro" };
  assert.equal((await f.notify(pro, { ...refund, sign: "tampered" })).statusCode, 401);
  assert.equal((await f.notify(pro, { ...payment, refund_fee: "5.00", gmt_refund: refund.gmt_refund })).rawBody, "success");
  assert.equal((await f.query(pro)).body.data.membership.tier, "pro");
  for (const response of await Promise.all([f.notify(pro, refund), f.notify(pro, refund), f.notify(pro, payment)])) {
    assert.equal(response.rawBody, "success");
  }
  const result = (await f.query(pro)).body.data;
  assert.equal(result.order.membershipApplied, false);
  assert.equal(result.membership.tier, "plus");
  const tx = (await f.database.listAiNovelBillingTransactions("ai_novel", "user_alice"))
    .find(item => item.providerTransactionId === pro);
  assert.equal(tx?.status, "refunded");
  assert.equal(tx?.amountMinor, 8800);
  assert.equal(tx?.refundAmountMinor, 8800);
  assert.equal(tx?.refundedAt, "2026-10-04T10:00:00.320Z");
  const event = await f.database.findAiNovelBillingWebhookEvent("ai_novel", "alipay:refund_pro");
  assert.equal(event?.eventType, "ALIPAY_FULL_REFUND");
  assert.equal(event?.occurredAt, tx?.refundedAt);
  assert.deepEqual(await f.database.listAiNovelAlipayRecovery("sandbox", "merchant", "seller", 20), []);
});

test("Alipay refund can precede a callback with the original payment date", async () => {
  const f = await fixture();
  const id = (await f.create()).body.data.order.orderId;
  const refund = { trade_status: "TRADE_CLOSED", refund_fee: "38.00",
    gmt_refund: "2026-10-04 18:00:00", gmt_payment: "" };
  for (const invalid of [{ refund_fee: "38.01" }, { gmt_refund: "2026-09-04 18:00:00" },
    { gmt_refund: "2026-09-31 18:00:00" }, { seller_id: "wrong" }]) {
    assert.equal((await f.notify(id, { ...refund, ...invalid })).statusCode, 400);
  }
  assert.equal((await f.notify(id, refund)).rawBody, "success");
  const [before] = await f.database.listAiNovelBillingTransactions("ai_novel", "user_alice");
  assert.equal(before.status, "refunded");
  assert.equal(before.purchasedAt, null);
  assert.equal((await f.notify(id, { gmt_payment: "2026-10-04 18:00:01" })).statusCode, 400);
  assert.equal((await f.notify(id)).rawBody, "success");
  const [after] = await f.database.listAiNovelBillingTransactions("ai_novel", "user_alice");
  assert.equal(after.status, "refunded");
  assert.equal(after.purchasedAt, NOW.toISOString());
  assert.equal(after.refundedAt, before.refundedAt);
  const result = (await f.query(id)).body.data;
  assert.equal(result.order.membershipApplied, false);
  assert.equal(result.membership.active, false);
});

test("optional seller configuration allows default-merchant checkout and settlement", async () => {
  for (const sellerId of [undefined, "", "   "]) {
    const f = await fixture({ sellerId });
    const created = await f.create(); assert.equal(created.statusCode, 200);
    const id = created.body.data.order.orderId;
    assert.equal((await f.create()).body.data.order.orderId, id);
    assert.notEqual((await f.notify(id, { app_id: "other" })).statusCode, 200);
    assert.notEqual((await f.notify(id, { total_amount: "0.01" })).statusCode, 200);
    assert.notEqual((await f.notify(id, { seller_id: "" })).statusCode, 200);
    f.setResponse({ ...f.fields(id), code: "10000" });
    assert.equal((await f.query(id)).body.data.order.membershipApplied, true);
    assert.equal((await f.notify(id)).rawBody, "success");
    assert.equal((await f.database.listAiNovelBillingTransactions("ai_novel", "user_alice")).length, 1);
  }
  const f = await fixture({ sellerId: undefined });
  const id = (await f.create()).body.data.order.orderId;
  assert.equal((await f.notify(id)).rawBody, "success");
  assert.equal((await f.query(id)).body.data.order.membershipApplied, true);
});

test("Alipay missing merchant keys and wrong region/channel are rejected", async () => {
  const missingApp = await fixture({ appId: undefined }); assert.equal((await missingApp.create()).statusCode, 503);
  const unconfigured = await fixture({ gateway: undefined, privateKeyPath: undefined, publicKeyPath: undefined }); assert.equal((await unconfigured.create()).statusCode, 503);
  const f = await fixture(); assert.equal((await f.create({ productKey: "plus_monthly", platform: "web", distribution: "direct_android", checkoutMode: "desktop_web", idempotencyKey: "test_key_0001" })).statusCode, 403);
});

test("sandbox checkout without callbacks settles through verified query", async () => {
  const f = await fixture({ notifyUrl: undefined, returnUrl: undefined });
  const created = await f.create();
  assert.equal(created.statusCode, 200);
  const id = created.body.data.order.orderId;
  f.setResponse({ ...f.fields(id), code: "10000" });
  const result = await f.query(id);
  assert.equal(result.body.data.order.membershipApplied, true);
  assert.equal(result.body.data.membership.active, true);
});

test("client cancellation permits a new idempotency intent while preserving old pending order", async () => {
  const f = await fixture(); const first = (await f.create()).body.data.order.orderId;
  const next = await f.create({ productKey: "plus_monthly", platform: "android", distribution: "direct_android", idempotencyKey: "new_intent_after_cancel" });
  assert.equal(next.statusCode, 200); assert.notEqual(next.body.data.order.orderId, first);
  assert.equal((await f.database.findAiNovelAlipayOrder(first))!.status, "pending");
});

test("admin Alipay effective filters, real trade search and immutable createdAt agree", async () => {
  const f = await fixture(); const id = (await f.create()).body.data.order.orderId;
  await f.notify(id);
  const row = (await f.database.listAiNovelBillingTransactions("ai_novel", "user_alice"))[0];
  await f.database.upsertAiNovelBillingTransaction({ ...row, observedAt: "2026-10-05T10:00:00Z", purchasedAt: "2026-10-05T09:00:00Z", createdAt: "2026-10-05T09:00:00Z", expiresAt: "2099-01-01T00:00:00Z" });
  const admin = new AiNovelBillingAdminService(f.database);
  const active = await admin.listOrders({ provider: "alipay", status: "entitlement_active", providerTransactionId: "202610040000000001", createdTo: "2026-10-04T12:00:00Z" });
  assert.equal(active.items.length, 1); assert.equal(active.items[0].createdAt, NOW.toISOString()); assert.equal(active.items[0].providerOrderId, "202610040000000001");
  await f.database.upsertAiNovelBillingTransaction({ ...row, observedAt: "2026-10-06T10:00:00Z", expiresAt: "2026-01-01T00:00:00Z" });
  assert.equal((await admin.listOrders({ provider: "alipay", status: "expired" })).items.length, 1);
  assert.equal((await admin.listOrders({ provider: "alipay", status: "entitlement_active" })).items.length, 0);
});

test("failed native signing is terminal without leaking SDK errors", async () => {
  const gateway: AlipayGateway = { payment: async () => { throw new Error("SECRET_PROVIDER_PAYLOAD"); }, query: async () => { throw new Error("must_not_query"); }, verifyNotify: async () => false };
  const f = await fixture({ gateway }); assert.equal((await f.create()).statusCode, 503);
  const row = (await new AiNovelBillingAdminService(f.database).listOrders({ status: "failed" })).items[0];
  const query = await f.query(row.checkoutId!); assert.equal(query.body.data.order.status, "failed"); assert.equal(query.body.data.syncStatus, "complete");
  assert.ok(!JSON.stringify(f.logger.records).includes("SECRET_PROVIDER_PAYLOAD"));
});

test("Cashier preparation failure stays pending and mode belongs to idempotency identity", async () => {
  const gateway: AlipayGateway = { payment: async () => { throw new Error("SECRET_PROVIDER_PAYLOAD"); },
    query: async () => ({ code: "40004" }), verifyNotify: async () => false };
  const f = await fixture({ gateway });
  const body = { productKey: "plus_monthly", platform: "web", distribution: "web", idempotencyKey: "cashier_prepare_failure", checkoutMode: "desktop_web" };
  const create = (input: unknown) => f.app.handle({ method: "POST", path: ORDERS, headers: f.headers, body: input });
  assert.equal((await create(body)).statusCode, 503);
  const rows = (await new AiNovelBillingAdminService(f.database).listOrders({ provider: "alipay", status: "pending" })).items;
  assert.equal(rows.length, 1);
  assert.equal((await create(body)).statusCode, 503);
  assert.equal((await create({ ...body, checkoutMode: "mobile_web" })).statusCode, 409);
  assert.equal((await create({ ...body, platform: "windows", distribution: "windows", checkoutMode: "mobile_web" })).statusCode, 400);
  assert.equal((await f.query(rows[0].checkoutId!)).body.data.order.status, "pending");
  assert.ok(!JSON.stringify(f.logger.records).includes("SECRET_PROVIDER_PAYLOAD"));
});

test("expired checkout replay has no payment; only a verified expired trade-not-exist query closes it", async () => {
  let time = new Date(NOW);
  const f = await fixture({ now: () => time }); const id = (await f.create()).body.data.order.orderId;
  time = new Date(NOW.getTime() + 359_000);
  const resumed = (await f.create()).body.data;
  assert.ok(resumed.payment);
  assert.equal(resumed.order.expiresAt, new Date(NOW.getTime() + 360_000).toISOString());
  time = new Date(NOW.getTime() + 360_000);
  const replay = await f.create(); assert.equal(replay.body.data.order.orderId, id); assert.equal(replay.body.data.payment, null);
  assert.equal((await f.query(id)).body.data.order.status, "pending");
  f.setResponse({ code: "40004", sub_code: "ACQ.TRADE_NOT_EXIST" });
  assert.equal((await f.query(id)).body.data.order.status, "closed");
});

test("RC synchronization cannot erase expired Alipay or its active Plus fallback after Pro expiry", async () => {
  const f = await fixture(); const plus = (await f.create({ productKey: "plus_yearly", platform: "android", distribution: "direct_android", idempotencyKey: "plus_year_key" })).body.data.order.orderId;
  await f.notify(plus, { total_amount: "298.00" });
  const pro = (await f.create({ productKey: "pro_monthly", platform: "web", distribution: "web", checkoutMode: "desktop_web", idempotencyKey: "pro_month_key" })).body.data.order.orderId;
  await f.notify(pro, { total_amount: "88.00", trade_no: "202610040000000002" });
  let time = new Date("2026-11-05T10:00:00Z");
  const service = new AiNovelBillingService(f.database, { secretApiKey: "test", revenueCatProjectId: "proj_test", revenueCatAppId: "rc_test", now: () => time,
    fetcher: fixtureFetcher(async () => Response.json(snapshot({ entitlements: {}, subscriptions: {} })), "rc_test") }, f.logger);
  const sync = () => service.syncMembership({ provider: "revenuecat", userId: "user_alice", requestId: "fallback_test", reason: "retry" });
  assert.equal((await sync()).membership.planKey, "plus_yearly"); assert.equal((await service.getMembership("user_alice")).active, true);
  time = new Date("2027-11-05T10:00:00Z");
  const expired = (await sync()).membership; assert.equal(expired.active, false); assert.equal(expired.source, "alipay"); assert.equal(expired.state, "expired");
});

test("concurrent query and notify settle once; late provider overlap is paid but unapplied", async () => {
  const f = await fixture(); const id = (await f.create()).body.data.order.orderId;
  f.setResponse({ ...f.fields(id), code: "10000" });
  await Promise.all([f.query(id), f.notify(id), f.notify(id)]);
  assert.equal((await f.database.findAiNovelAlipayOrder(id))!.membershipExpiresAt, "2026-11-04T10:00:00.000Z");
  const second = (await f.create({ productKey: "plus_monthly", platform: "android", distribution: "direct_android", idempotencyKey: "another_paid_intent" })).body.data.order.orderId;
  await f.database.upsertAiNovelBillingMembership({ appId: "ai_novel", userId: "user_alice", active: true, state: "active", tier: "pro", planKey: "pro_yearly",
    expiresAt: "2099-01-01T00:00:00Z", source: "app_store", autoRenew: true, managementUrl: null, accountDeletedAt: null, lastSyncedAt: NOW.toISOString() });
  await f.notify(second, { trade_no: "202610040000000002" });
  const result = (await f.query(second)).body.data; assert.equal(result.order.status, "paid"); assert.equal(result.order.membershipApplied, false); assert.equal(result.order.conflict, "provider_conflict"); assert.equal(result.syncStatus, "pending");
  assert.equal((await f.create({ productKey: "plus_monthly", platform: "android", distribution: "direct_android", idempotencyKey: "blocked_new_intent" })).statusCode, 409);
});

test("actual HTTP form Buffer acknowledgement is exactly success, bounded, and logs redact checkout", async () => {
  const f = await fixture(); const id = (await f.create()).body.data.order.orderId;
  const server = createServer(async (req, res) => {
    try {
      const result = await f.app.handle({ method: req.method!, path: req.url!, headers: { "content-type": req.headers["content-type"] }, body: await readRequestBody(req, req.headers["content-type"], 16384) });
      res.statusCode = result.statusCode; res.setHeader("Content-Type", result.contentType ?? "application/json");
      res.end(result.rawBody ?? encodeHttpResponseBody(result.body, result.contentType));
    } catch { res.statusCode = 400; res.end("rejected"); }
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  try {
    const address = server.address() as { port: number };
    const response = await fetch(`http://127.0.0.1:${address.port}${NOTIFY}`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(f.fields(id)).toString() });
    assert.equal(response.status, 200); assert.equal(await response.text(), "success");
    const oversized = await fetch(`http://127.0.0.1:${address.port}${NOTIFY}`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: "a=" + "x".repeat(16384) }); assert.equal(oversized.status, 400);
    const logs = JSON.stringify(f.logger.records); assert.ok(logs.includes("notify_settled")); assert.ok(!logs.includes("secret_checkout_payload")); assert.ok(!logs.includes("test_valid"));
  } finally { await new Promise<void>(resolve => server.close(() => resolve())); }
});


for (const platform of ["web", "windows"] as const) {
test(`${platform} desktop cashier mode persists, replays and cannot cross platform or mode`, async () => {
  const f = await fixture();
  const body = { productKey: "plus_monthly", platform, distribution: platform,
    idempotencyKey: "desktop_cashier_01", checkoutMode: "desktop_web" };
  const create = (input: unknown) => f.app.handle({ method: "POST", path: ORDERS, headers: f.headers, body: input });
  const first = await create(body);
  assert.equal(first.statusCode, 200);
  const id = first.body.data.order.orderId;
  assert.equal(first.body.data.payment.type, "page");
  assert.equal((await f.database.findAiNovelAlipayOrder(id))!.checkoutMode, "desktop_web");
  assert.equal((await create(body)).body.data.order.orderId, id);
  assert.equal((await create({ ...body, checkoutMode: "qr" })).statusCode, 400);
  assert.equal((await create({ ...body, platform: platform === "web" ? "windows" : "web", distribution: platform === "web" ? "windows" : "web" })).statusCode, 409);
  assert.equal((await create({ ...body, platform: "android", distribution: "direct_android" })).statusCode, 400);
  if (platform === "windows") assert.equal((await create({ ...body, checkoutMode: "mobile_web" })).statusCode, 400);
});
}

test('Alipay market attribution is persisted independently, frozen on replay and retained during settlement',async()=>{
  const f=await fixture();
  const input={productKey:'plus_yearly',platform:'android',distribution:'china_android_store',idempotencyKey:'market_key_123',market:'xiaomi'};
  const create=(body:Record<string,unknown>)=>f.app.handle({method:'POST',path:ORDERS,headers:f.headers,body});
  const response=await create(input);assert.equal(response.statusCode,200);
  const id=response.body.data.order.orderId;
  assert.equal((await f.database.findAiNovelAlipayOrder(id))?.market,'xiaomi');
  assert.equal((await create({...input,market:'vivo'})).statusCode,409);
  assert.equal((await create({...input,market:'app_store'})).statusCode,400);
  f.setResponse({...f.fields(id,{total_amount:'298.00'}),code:'10000'});
  assert.equal((await f.query(id)).body.data.order.status,'paid');
  assert.equal((await f.database.listAiNovelBillingTransactions('ai_novel','user_alice')).find(tx=>tx.checkoutId===id)?.market,'xiaomi');
  const admin=new AiNovelBillingAdminService(f.database);
  assert.equal((await admin.listOrders({checkoutId:id})).items[0].market,'xiaomi');
  await f.close();
});

for (const platform of ["web", "windows"] as const) {
  test(`${platform} rejects removed QR mode and missing checkout mode before order creation`, async () => {
    const f = await fixture();
    for (const checkoutMode of ["qr", undefined]) {
      const response = await f.app.handle({ method: "POST", path: ORDERS, headers: f.headers,
        body: { productKey: "plus_monthly", platform, distribution: platform,
          idempotencyKey: "removed_qr_mode_01", ...(checkoutMode ? { checkoutMode } : {}) } });
      assert.equal(response.statusCode, 400);
    }
    assert.equal((await new AiNovelBillingAdminService(f.database).listOrders({ provider: "alipay" })).items.length, 0);
  });
}

test("whole-term upgrade preserves expiry and credit window across replay and a subsequent Pro renewal", async () => {
  let now = NOW;
  const f = await fixture({ now: () => now });
  const quote = () => f.app.handle({ method: "GET", path: "/api/v1/ai_novel/billing/alipay/upgrade-quote",
    headers: f.headers, query: { platform: "android", distribution: "direct_android" } });
  const input = { platform: "android", distribution: "direct_android" };
  assert.equal((await quote()).statusCode, 409);
  const plus = await f.create();
  const id = plus.body.data.order.orderId;
  await f.notify(id);
  const first = (await quote()).body.data;
  assert.equal(first.amountMinor, 5000);
  now = new Date("2026-10-04T11:35:00Z");
  const renewal = await f.create({ ...input, productKey: "plus_yearly", idempotencyKey: "renew_annual" });
  assert.equal(renewal.body.data.order.expiresAt, new Date(now.getTime() + 360_000).toISOString());
  await f.notify(renewal.body.data.order.orderId, { total_amount: "298.00", gmt_payment: "2026-10-04 19:35:00", trade_no: "202610040000000002" });
  const q = (await quote()).body.data;
  assert.equal(q.remainingHours, 396 * 24 - 1);
  assert.equal(q.amountMinor, 30000 + Math.round(5000 * 743 / 744));
  const request = { ...input, productKey: q.productKey, upgradeQuoteId: q.quoteId, idempotencyKey: "upgrade_1" };
  assert.equal((await f.create({ ...request, upgradeQuoteId: first.quoteId })).statusCode, 409);
  const created = (await f.create(request)).body.data.order;
  assert.equal(created.expiresAt, new Date(now.getTime() + 360_000).toISOString());
  assert.equal(created.amountMinor, q.amountMinor);
  assert.equal((await f.create({ ...request, idempotencyKey: "upgrade_2" })).statusCode, 409);
  assert.equal((await f.create(request)).body.data.order.orderId, created.orderId);
  const payment = { total_amount: (q.amountMinor / 100).toFixed(2), gmt_payment: "2026-10-04 19:35:00", trade_no: "202610040000000003" };
  await f.notify(created.orderId, payment);
  await f.notify(created.orderId, payment);
  const membership = () => f.database.findAiNovelBillingMembership("ai_novel", "user_alice");
  assert.equal((await membership())?.tier, "pro");
  assert.equal((await membership())?.creditWindowAnchorAt, NOW.toISOString());
  assert.equal((await membership())?.expiresAt, q.membershipExpiresAt);
  assert.equal((await quote()).statusCode, 409);
  now = new Date("2026-10-04T12:00:00Z");
  const pro = await f.create({ ...input, productKey: "pro_monthly", idempotencyKey: "renew_pro" });
  assert.equal(pro.body.data.order.amountMinor, 8800);
  await f.notify(pro.body.data.order.orderId, { total_amount: "88.00", gmt_payment: "2026-10-04 20:00:00", trade_no: "202610040000000004" });
  assert.equal((await membership())?.expiresAt, "2027-12-04T10:00:00.000Z");
});

test("upgrade retries resume pending payment, block overlapping legacy orders and wait for verified closure", async () => {
  let now = NOW;
  let signingFails = false;
  const gateway: AlipayGateway = {
    payment: async () => {
      if (signingFails) throw new Error("Signing failed");
      return { type: "app", orderString: "test" };
    },
    query: async () => ({ code: "40004", sub_code: "ACQ.TRADE_NOT_EXIST" }),
    verifyNotify: async fields => fields.sign === "test_valid",
  };
  const f = await fixture({ now: () => now, gateway });
  const quote = () => f.app.handle({ method: "GET", path: "/api/v1/ai_novel/billing/alipay/upgrade-quote",
    headers: f.headers, query: { platform: "android", distribution: "direct_android" } });
  const input = { platform: "android", distribution: "direct_android" };
  await f.notify((await f.create()).body.data.order.orderId);
  const q = (await quote()).body.data;
  assert.equal(q.plusOrderIds, undefined);
  const upgrade = { ...input, productKey: q.productKey, idempotencyKey: q.quoteId, upgradeQuoteId: q.quoteId };
  const id = (await f.create(upgrade)).body.data.order.orderId;
  assert.equal((await quote()).body.data.quoteId, q.quoteId);
  assert.equal((await f.create(upgrade)).body.data.order.orderId, id);
  signingFails = true;
  assert.equal((await f.create(upgrade)).statusCode, 503);
  assert.equal((await f.database.findAiNovelAlipayOrder(id))?.status, "pending");
  signingFails = false;
  const legacy = { ...input, productKey: "pro_yearly", idempotencyKey: "legacy_01" };
  assert.equal((await f.create(legacy)).statusCode, 409);
  now = new Date(NOW.getTime() + 31 * 60_000);
  assert.equal((await quote()).statusCode, 409);
  assert.equal((await f.create(legacy)).statusCode, 409);
  await f.query(id);
  const fresh = (await quote()).body.data;
  assert.notEqual(fresh.quoteId, q.quoteId);
  assert.equal((await f.create(legacy)).statusCode, 200);
  assert.equal((await f.create({ ...upgrade, upgradeQuoteId: fresh.quoteId, idempotencyKey: fresh.quoteId })).statusCode, 409);
});

test("refund of a future quarterly renewal keeps Pro on the original paid month", async () => {
  const f = await fixture();
  const input = { platform: "android", distribution: "direct_android" };
  await f.notify((await f.create()).body.data.order.orderId);
  const future = (await f.create({ ...input, productKey: "plus_quarterly", idempotencyKey: "renew_03" })).body.data.order.orderId;
  const paid = { total_amount: "98.00", trade_no: "202610040000000002", gmt_payment: "2026-10-04 18:00:01" };
  await f.notify(future, paid);
  const q = (await f.app.handle({ method: "GET", path: "/api/v1/ai_novel/billing/alipay/upgrade-quote",
    headers: f.headers, query: input })).body.data;
  assert.equal(q.amountMinor, 18000);
  const id = (await f.create({ ...input, productKey: q.productKey, idempotencyKey: q.quoteId, upgradeQuoteId: q.quoteId })).body.data.order.orderId;
  await f.notify(id, { total_amount: "180.00", trade_no: "202610040000000003", gmt_payment: "2026-10-04 18:00:02" });
  await f.notify(future, { ...paid, trade_status: "TRADE_CLOSED", refund_fee: "98.00", gmt_refund: "2026-10-04 18:00:03", notify_id: "refund_quarter" });
  assert.equal((await f.database.findAiNovelAlipayOrder(id))?.membershipExpiresAt, "2026-11-04T10:00:00.000Z");
});

test("hourly quote counts the partial hour, rejects stale prices and ends at exact expiry", async () => {
  let now = NOW;
  const f = await fixture({ now: () => now });
  const input = { platform: "web", distribution: "web" };
  const quote = () => f.app.handle({ method: "GET", path: "/api/v1/ai_novel/billing/alipay/upgrade-quote", headers: f.headers, query: input });
  await f.notify((await f.create()).body.data.order.orderId);
  now = new Date("2026-11-04T06:35:00Z");
  const first = (await quote()).body.data;
  assert.equal(first.remainingHours, 4);
  assert.equal(first.validUntil, "2026-11-04T07:00:00.000Z");
  now = new Date(first.validUntil);
  assert.equal((await quote()).body.data.remainingHours, 3);
  assert.equal((await f.create({ ...input, checkoutMode: "desktop_web", productKey: first.productKey,
    idempotencyKey: first.quoteId, upgradeQuoteId: first.quoteId })).statusCode, 409);
  now = new Date("2026-11-04T09:59:00Z");
  assert.equal((await quote()).body.data.remainingHours, 1);
  now = new Date(first.membershipExpiresAt);
  assert.equal((await quote()).statusCode, 409);
});

test("quarterly Plus can start a full Pro year with unused credit, never a shorter term", async () => {
  let now = NOW;
  const f = await fixture({ now: () => now });
  const channel = { platform: "android", distribution: "direct_android" };
  const quote = (options = true) => f.app.handle({ method: "GET", path: "/api/v1/ai_novel/billing/alipay/upgrade-quote",
    headers: f.headers, query: { ...channel, ...(options && { includeLonger: "true" }) } });
  const plus = await f.create({ ...channel, productKey: "plus_quarterly", idempotencyKey: "quarter_plus" });
  await f.notify(plus.body.data.order.orderId, { total_amount: "98.00" });
  const legacy = (await quote(false)).body.data;
  assert.equal(legacy.amountMinor, 13000);
  assert.equal(legacy.longerTerms, undefined);
  const q = (await quote()).body.data;
  assert.equal(q.quoteId, legacy.quoteId);
  assert.equal(q.unusedPlusMinor, 9800);
  assert.equal(q.creditMinor, undefined);
  assert.equal(q.longerTerms.length, 1);
  const year = q.longerTerms[0];
  assert.equal(year.productKey, "pro_yearly");
  assert.equal(year.amountMinor, 50000);
  assert.equal(year.creditMinor, 9800);
  const input = { ...channel, productKey: year.productKey, upgradeQuoteId: year.quoteId, idempotencyKey: year.quoteId };
  assert.equal((await f.create({ ...input, productKey: "pro_monthly" })).statusCode, 409);
  now = new Date(NOW.getTime() + 46 * 86400000);
  assert.equal((await f.create(input)).statusCode, 409);
  const partial = (await quote()).body.data;
  assert.equal(partial.unusedPlusMinor, 4900);
  assert.equal(partial.amountMinor, 6500);
  const half = partial.longerTerms[0];
  assert.equal(half.creditMinor, 4900);
  assert.equal(half.amountMinor, 54900);
  const order = (await f.create({ ...input, upgradeQuoteId: half.quoteId, idempotencyKey: half.quoteId })).body.data.order;
  assert.equal(order.amountMinor, 54900);
  assert.equal((await quote(false)).statusCode, 409);
  assert.equal((await quote()).body.data.quoteId, half.quoteId);
  now = new Date(now.getTime() + 60000);
  const payment = { total_amount: "549.00", gmt_payment: "2026-11-19 18:01:00", trade_no: "202611190000000002" };
  await f.notify(order.orderId, payment);
  await f.notify(order.orderId, payment);
  const membership = await f.database.findAiNovelBillingMembership("ai_novel", "user_alice");
  assert.equal(membership?.tier, "pro");
  assert.equal(membership?.expiresAt, "2027-11-19T10:01:00.000Z");
});

test("longer options include monthly to quarterly but never shorten prepaid renewals", async () => {
  const f = await fixture();
  const channel = { platform: "android", distribution: "direct_android" };
  const quote = async () => (await f.app.handle({ method: "GET", path: "/api/v1/ai_novel/billing/alipay/upgrade-quote",
    headers: f.headers, query: { ...channel, includeLonger: "true" } })).body.data;
  await f.notify((await f.create()).body.data.order.orderId);
  const monthly = await quote();
  assert.deepEqual(monthly.longerTerms.map(({ productKey, amountMinor }) => [productKey, amountMinor]),
    [["pro_quarterly", 19000], ["pro_yearly", 56000]]);
  const extra = await f.create({ ...channel, productKey: "plus_yearly", idempotencyKey: "annual_renewal" });
  await f.notify(extra.body.data.order.orderId, { total_amount: "298.00", trade_no: "202610040000000004" });
  const prepaid = await quote();
  assert.deepEqual(prepaid.longerTerms, []);
  assert.equal(prepaid.amountMinor, 35000);
  assert.equal(prepaid.unusedPlusMinor, 33600);
});
