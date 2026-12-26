import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const repo = fileURLToPath(new URL("../../", import.meta.url));
const admin = path.join(repo, "apps/admin-web");
const { buildSync } = createRequire(path.join(admin, "package.json"))("esbuild");

for (const plan of [
  { label: "STEP Global", key: "step-global", accountType: "step-plan", name: "Step Coding Plan" },
  { label: "MiniMax CN", key: "minimax-cn", accountType: "minimax-plan", name: "MiniMax Coding Plan" },
]) test(`${plan.name} links an existing provider and refreshes the quota table`, async t => {
  const miniMax = plan.accountType === "minimax-plan";
  const artifacts = path.join(repo, ".artifacts", plan.accountType);
  await mkdir(artifacts, { recursive: true });
  const script = buildSync({
    stdin: { resolveDir: admin, loader: "tsx", contents: `
      import {createRoot} from 'react-dom/client';
      import {MemoryRouter} from 'react-router';
      import BalanceAccountsRoute from './app/routes/balance-accounts';
      createRoot(document.querySelector('#root')).render(<MemoryRouter><BalanceAccountsRoute /></MemoryRouter>);
    ` },
    jsx: "automatic", bundle: true, write: false, define: { "process.env.NODE_ENV": '"production"' },
  }).outputFiles[0].text;
  const browser = await chromium.launch({ headless: true, channel: "chromium" });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1420, height: 840 }, timezoneId: "Asia/Shanghai" });
  page.setDefaultTimeout(7000);
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  const doc = {
    accounts: [], providerOptions: [plan],
    config: { intervalMinutes: 5, warningRepeatHours: 24, criticalRepeatHours: 4, failureCount: 3, recoverySamples: 2, rules: [] },
  };
  let checks = 0;
  await page.route("http://localhost/**", async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.pathname === "/") return route.fulfill({ contentType: "text/html", body: '<meta charset="utf-8"><div style="padding:24px" id="root"></div>' });
    let data = doc;
    if (url.pathname.endsWith("/refresh")) {
      checks++;
      data = { status: "ok", lastSuccessAt: "2026-12-26T14:40:22Z", stale: false,
        metrics: [{ kind: "step_plan_remaining", remaining: 99.99998835, creditRemaining: 7999999068, creditTotal: 8000000000,
          unit: "%", allowed: checks === 1, expiresAt: "2027-01-25T14:22:55Z" }] };
      if (miniMax) {
        data.lastSuccessAt = "2026-12-26T14:50:21Z";
        data.metrics = [
          { kind: "minimax_5h_remaining", unit: "%", remaining: 100, resetAt: "2026-12-26T19:49:22Z" },
          { kind: "minimax_weekly_remaining", unit: "%", remaining: checks === 1 ? 100 : 95, resetAt: "2027-01-02T14:49:06Z" },
        ];
      }
      doc.accounts[0].sample = data;
    } else if (request.method() === "POST") {
      data = request.postDataJSON();
      doc.accounts.push({ ...data, id: plan.key, credentialConfigured: true, mode: "automatic", alert: { level: "healthy" } });
    }
    await route.fulfill({ json: { code: "OK", data } });
  });
  await page.goto("http://localhost/");
  await page.addScriptTag({ content: script });
  await page.getByText("新增账号").click();
  await page.locator("#name").fill(plan.label);
  await page.locator(".ant-modal .ant-select").first().click();
  await page.getByText(plan.name, { exact: true }).click();
  await page.getByText("复用关联 LLM Provider 的密钥").waitFor();
  const save = page.locator(".ant-modal .ant-btn-primary");
  await save.click();
  await page.getByText(`请选择 ${plan.name} 供应商`).waitFor();
  await page.locator(".ant-modal .ant-select").last().click();
  await page.getByText(`${plan.label}（${plan.key}）`, { exact: true }).click();
  await page.keyboard.press("Escape");
  await page.locator(".ant-modal").screenshot({ path: path.join(artifacts, "editor.png"), animations: "disabled" });
  await save.click();
  await page.getByText("等待查询").waitFor();
  assert.deepEqual(doc.accounts[0].providers, [plan.key]);
  assert.equal(doc.accounts[0].warning, 20);
  assert.equal(doc.accounts[0].critical, 5);
  assert.equal(doc.accounts[0].alerts, false);
  assert.ok(!("credential" in doc.accounts[0]));
  await page.getByRole("button", { name: "刷新余额" }).click();
  await page.getByText(miniMax ? "5 小时剩余：100%" : "7,999,999,068 / 8,000,000,000 Credits").waitFor();
  await page.locator(".ant-card").first().screenshot({ path: path.join(artifacts, "quota.png"), animations: "disabled" });
  await page.getByRole("button", { name: "全部刷新" }).click();
  await page.getByText(miniMax ? "7 天剩余：95%" : "当前不可调用").waitFor();
  assert.equal(checks, 2);
  assert.deepEqual(errors, []);
});
