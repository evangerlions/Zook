import { seedAlipayPrices } from "./alipay-pricing-fixture.ts";
import { createApplication } from "./create-test-application.ts";
import { buildDefaultSeed } from "../../src/infrastructure/database/prisma/default-seed.ts";
import type { AlipayGateway } from "../../src/modules/billing/alipay-models.ts";

export const ORDERS = "/api/v1/ai_novel/billing/alipay/orders";
export const NOTIFY = "/api/v1/ai_novel/billing/webhooks/alipay";
export const NOW = new Date("2026-10-04T10:00:00Z");
export async function fixture(overrides: Record<string, unknown> = {}) {
  const seed = buildDefaultSeed();
  seedAlipayPrices(seed);
  seed.appUsers!.push({ id: "alipay_alice", appId: "ai_novel", userId: "user_alice", status: "ACTIVE", accountRegion: "CN", joinedAt: NOW.toISOString() });
  seed.appUsers!.push({ id: "alipay_bob", appId: "ai_novel", userId: "user_bob", status: "ACTIVE", accountRegion: "CN", joinedAt: NOW.toISOString() });
  let response: Record<string, unknown> = { code: "40004" };
  const gateway: AlipayGateway = { payment: async order => order.platform === "android" ? { type: "app", orderString: "secret_checkout_payload" } : { type: "page", url: "https://openapi-sandbox.dl.alipaydev.com/gateway.do?secret" },
    query: async () => response, verifyNotify: async fields => fields.sign === "test_valid" };
  const runtime = await createApplication({ seed, alipay: { sandbox: { appId: "merchant", sellerId: "seller", notifyUrl: "https://example.test/notify", returnUrl: "https://example.test/return", gateway, now: () => NOW, ...overrides } }, revenueCat: { now: () => NOW } });
  const token = runtime.services.tokenService.issueAccessToken("user_alice", "ai_novel");
  const headers = { "x-app-id": "ai_novel", authorization: `Bearer ${token}` };
  const create = (body: Record<string, unknown> = { productKey: "plus_monthly", platform: "android", distribution: "direct_android", idempotencyKey: "test_key_0001" }) => runtime.app.handle({ method: "POST", path: ORDERS, headers, body });
  const query = async (id: string) => {
    const sync = await runtime.app.handle({ method: "POST", path: "/api/v1/ai_novel/billing/sync", headers,
      body: { provider: "alipay", purchaseReference: { kind: "alipay_order", id } } });
    if (sync.statusCode !== 200) return sync;
    const read = await runtime.app.handle({ method: "GET", path: `${ORDERS}/${id}`, headers });
    return { ...read, body: { ...read.body, data: { ...read.body.data, syncStatus: sync.body.data.syncStatus } } };
  };
  const fields = (id: string, extra: Record<string, string> = {}) => ({ out_trade_no: id, app_id: "merchant", seller_id: "seller", trade_no: "202610040000000001", total_amount: "38.00", trade_status: "TRADE_SUCCESS", gmt_payment: "2026-10-04 18:00:00", sign_type: "RSA2", sign: "test_valid", ...extra });
  const notify = (id: string, extra?: Record<string, string>) => runtime.app.handle({ method: "POST", path: NOTIFY, headers: { "content-type": "application/x-www-form-urlencoded" }, body: Buffer.from(new URLSearchParams(fields(id, extra)).toString()) });
  return { ...runtime, create, query, notify, fields, setResponse: (value: Record<string, unknown>) => { response = value; }, headers };
}
