import assert from "node:assert/strict";
import test from "node:test";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
const req = createRequire(new URL("../../apps/admin-web/package.json", import.meta.url));
const { buildSync } = req("esbuild"), { createElement } = req("react"), { renderToStaticMarkup } = req("react-dom/server");
const bundle = buildSync({ entryPoints: [fileURLToPath(new URL("../../apps/admin-web/app/components/billing-balance-metrics.tsx", import.meta.url))], bundle: true, platform: "node", format: "cjs", packages: "external", jsx: "automatic", write: false });
const mod = { exports: {} as any }; new Function("require", "module", "exports", bundle.outputFiles[0].text)(req, mod, mod.exports);
const BillingBalanceMetrics = mod.exports.BillingBalanceMetrics;
test("balance widget identifies APP and H5 separately instead of two ambiguous numbers", () => {
  const html = renderToStaticMarkup(createElement(BillingBalanceMetrics, { metrics: [
    { kind: "geyan_app_remaining", remaining: 1430, unit: "次" }, { kind: "geyan_h5_remaining", remaining: 0, unit: "次" },
  ] }));
  assert.match(html, /APP 一键认证：1430 次/); assert.match(html, /H5 一键认证：0 次/);
  assert.match(renderToStaticMarkup(createElement(BillingBalanceMetrics, {})), /—/);
});

test("balance widget displays currency amounts to two decimal places without changing the sample", () => {
  const metrics = [
    { remaining: 22.544710299999906, unit: "USD" },
    { remaining: 127.51546325, unit: "USD" },
    { remaining: 8, unit: "USD" },
    { remaining: 0, unit: "USD" },
    { remaining: -3.456, unit: "CNY" },
    { remaining: null, unit: "USD" },
    { remaining: 1005, unit: "Credits" },
  ];
  const original = structuredClone(metrics);
  const html = renderToStaticMarkup(createElement(BillingBalanceMetrics, { metrics }));
  assert.match(html, /22\.54 USD/);
  assert.match(html, /127\.52 USD/);
  assert.match(html, /8\.00 USD/);
  assert.match(html, /0\.00 USD/);
  assert.match(html, /-3\.46 CNY/);
  assert.match(html, /未知 USD/);
  assert.match(html, /1005 Credits/);
  assert.doesNotMatch(html, /22\.544710299999906|127\.51546325/);
  assert.deepEqual(metrics, original);
});

test("balance widget shows Bailian monthly percentage and reset time", () => {
  const html = renderToStaticMarkup(createElement(BillingBalanceMetrics, { metrics: [{
    kind: "token_plan_monthly_remaining", remaining: 81.23567, unit: "%", resetAt: "2026-11-30T03:33:20.000Z",
  }] }));
  assert.match(html, /本月套餐剩余：81\.24%/);
  assert.match(html, /重置时间/);
});

test("balance widget labels each Ark Agent Plan quota window", () => {
  const html = renderToStaticMarkup(createElement(BillingBalanceMetrics, { metrics: [
    { kind: "agent_plan_5h_remaining", remaining: 95.344972, unit: "%" },
    { kind: "agent_plan_weekly_remaining", remaining: 89.8787, unit: "%" },
    { kind: "agent_plan_monthly_remaining", remaining: 85.71093, unit: "%" },
  ] }));
  assert.match(html, /5 小时剩余：95\.34%/);
  assert.match(html, /一周剩余：89\.88%/);
  assert.match(html, /一月剩余：85\.71%/);
});

test("OpenCode Go displays all three remaining percentages with separate resets", () => {
  const metrics = ["5h", "weekly", "monthly"].map((period, i) => ({
    kind: `opencode_go_${period}_remaining`, remaining: [100, 0, 72][i], unit: "%",
    resetAt: `2026-12-2${i}T12:00:00Z`,
  }));
  const html = renderToStaticMarkup(createElement(BillingBalanceMetrics, { metrics }));
  assert.match(html, /5 小时剩余：100%/);
  assert.match(html, /本周剩余：0%/);
  assert.match(html, /月度剩余：72%/);
  assert.equal(html.match(/重置时间/g)?.length, 3);
});

test("Step Plan shows exact remaining credits and distinguishes expiry from reset", () => {
  const render = (remaining: number, creditRemaining: number) => renderToStaticMarkup(createElement(BillingBalanceMetrics, { metrics: [{
    kind: "step_plan_remaining", remaining, unit: "%", creditRemaining, creditTotal: 8000000000, expiresAt: "2027-01-25T14:22:55.000Z",
  }] }));
  const html = render(99.99998835, 7999999068);
  assert.match(html, /套餐剩余：&gt;99.99%/);
  assert.match(html, /7,999,999,068 \/ 8,000,000,000 Credits/);
  assert.match(html, /到期时间/);
  assert.doesNotMatch(html, /重置时间/);
  assert.match(render(0, 0), /套餐剩余：0%/);
  assert.match(render(0.001, 80000), /&lt;0.01%/);
});

test("MiniMax keeps weekly exhaustion separate from an unlimited 5-hour window", () => {
  const html = renderToStaticMarkup(createElement(BillingBalanceMetrics, { metrics: [
    { kind: "minimax_5h_remaining", unit: "%", unlimited: true, remaining: null },
    { kind: "minimax_weekly_remaining", unit: "%", remaining: 0, resetAt: "2027-01-02T14:49:06Z" },
  ] }));
  assert.match(html, /5 小时剩余：不限/);
  assert.match(html, /7 天剩余：0%/);
  assert.equal(html.match(/重置时间/g)?.length, 1);
});
