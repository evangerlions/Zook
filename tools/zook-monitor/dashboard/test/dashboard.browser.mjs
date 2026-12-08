import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { dashboard } from '../../http.mjs';

let phase = 'degraded';
const fixtureTime = Date.now();
const monitor = { snapshot() {
  if (phase === 'failed') throw new Error('fixture failure');
  return {
    origin: 'https://app.youwoai.net',
    sampledAt: fixtureTime,
    checkSampledAt: {
      process: fixtureTime - 2_000,
      appConfig: fixtureTime - 2_000,
      sql: fixtureTime - 2_000,
      feedback: fixtureTime - 30_000,
      llm: fixtureTime - 30_000,
    },
    checks: {
      process: { status: 'ok', httpStatus: 200, ms: 199 },
      appConfig: { status: 'ok', httpStatus: 200, ms: 232 },
      sql: { status: 'ok', data: { pool: { idle: 2, total: 2, waiting: 0, checkoutMs: 1 }, blockers: { blockedSessions: 0, oldestIdleTransactionMs: 0 } } },
      feedback: { status: 'ok', data: { pendingReplies: 52, oldestPendingAt: '2026-08-11T00:56:10Z' } },
      llm: { status: 'ok', data: { windowMinutes: 15, business: { success: 64, failure: 0, timeout: 0, cancelled: 1 }, moderation: { success: 0, failure: 0, timeout: 0, cancelled: 0 } } },
    },
    signals: { feedback: phase === 'degraded' ? 'down' : 'ok' },
    incidents: [{ id: 'test-feedback', signal: 'feedback', severity: 'warning',
      state: phase === 'degraded' ? 'open' : 'resolved', investigation: 'complete', openedAt: Date.now() - 60_000 }],
  };
} };
const incidents = { detail: async (id) => ({ id, state: 'open', severity: 'warning', context: [{ pendingReplies: 52 }] }) };
const assets = fileURLToPath(new URL('../build/web/', import.meta.url));
const server = dashboard({ monitor, incidents, assets, readiness: () => ({ ops: true, lark: true, email: true, codex: true }) });
const browser = await chromium.launch({ channel: 'chrome', headless: true });
try {
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}/`;
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  let monitorRequests = 0;
  page.on('request', (request) => {
    if (request.url().endsWith('/monitor/status')) monitorRequests++;
  });
  await page.clock.install({ time: fixtureTime });
  await page.goto(url);
  await page.getByRole('heading', { level: 1, name: 'Some checks need attention' }).waitFor();
  assert.equal(await page.getByText('System overview', { exact: true }).count(), 0);
  const checked = page.locator('.check-labels').getByText('Checked', { exact: true });
  assert.equal(await checked.isVisible(), true);
  assert.equal(await page.locator('.check-age time').count(), 5);
  const processAge = page.locator('[data-check="process"] time');
  const sample = page.locator('[data-check="process"] .reading');
  const status = page.locator('[data-check="process"] .check-status');
  assert.ok((await sample.boundingBox()).x < (await processAge.boundingBox()).x);
  assert.ok((await processAge.boundingBox()).x < (await status.boundingBox()).x);
  const feedbackAge = page.locator('[data-check="feedback"] time');
  const seconds = async (row) => Number((await row.textContent()).match(/^(\d+)s ago$/)[1]);
  assert.equal(await seconds(feedbackAge) - await seconds(processAge), 28);
  const before = await seconds(processAge);
  await page.clock.runFor(2000);
  assert.ok(await seconds(processAge) >= before + 2);
  assert.equal(monitorRequests, 1);
  await page.getByRole('button', { name: /Feedback/ }).click();
  const dialog = page.getByRole('dialog', { name: 'Incident details' });
  await dialog.getByText('test-feedback').waitFor();
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'hidden' });
  phase = 'healthy';
  await page.getByRole('button', { name: 'Refresh' }).click();
  await page.getByRole('heading', { name: 'All checks healthy' }).waitFor();
  await page.getByText('resolved', { exact: true }).waitFor();
  phase = 'failed';
  await page.getByRole('button', { name: 'Refresh' }).click();
  await page.getByText('Refresh failed. Showing last successful sample.').waitFor();
  await page.getByText('52 awaiting reply').waitFor();
  phase = 'degraded';
  await page.setViewportSize({ width: 320, height: 700 });
  await page.reload();
  await page.getByRole('heading', { name: 'Some checks need attention' }).waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320);
  assert.equal(await page.locator('[data-check="process"] .check-age-label').isVisible(), true);
  assert.deepEqual(errors, []);
  console.log('Browser checks passed: incident detail, recovery, stale sample, and 320px layout.');
} finally {
  await browser.close();
  server.close();
}
