import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { Incidents } from "./incidents.mjs";
import { Notifications } from "./notifications.mjs";
import { emailEvidence } from "./email-content.mjs";

test("service email reports onset, safe diagnostics and recovery after restart", async t => {
  const dir = await mkdtemp(join(tmpdir(), "zook-mail-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const incidents = new Incidents(join(dir, "alerts"), join(dir, "state"));
  const now = Date.parse("2026-12-26T03:00:00Z");
  await incidents.load();
  const good = { status: "ok", httpStatus: 200, ms: 51 };
  const sample = {
    appConfig: { status: "down", ms: 6001, reason: "timeout", deadlineMs: 6000,
      headersMs: 320, encoding: "gzip", httpStatus: 200, message: "SECRET" },
    process: good,
    sql: { status: "ok", data: { pool: { total: 10, waiting: 0, privacy: "SECRET" } } },
    network: { data: { origin: { status: "ok", process: good, appConfig: good },
      domesticOk: 3, globalOk: 3, reason: "public_path_failure", emergencyAllowed: false } },
  };
  const item = await incidents.open("service", sample, now);
  const mail = [];
  const queue = new Notifications({ incidents, transports: { email: async m => mail.push(m) }, now: () => now, log() {} });
  await queue.drainStandard();
  assert.match(mail[0].text, /公网配置超时，源站正常/);
  assert.match(mail[0].text, /HTTP 200 6001 ms 响应头 320 ms gzip 限时 6000 ms/);
  assert.match(mail[0].text, /SQL 正常/);
  assert.match(mail[0].text, /国内 3\/3，海外 3\/3/);
  assert.doesNotMatch(mail[0].text, /SECRET/);
  await incidents.resolve(item, { process: good, appConfig: good }, now + 45000);
  await incidents.load();
  queue.now = () => now + 90000;
  await queue.drainStandard();
  assert.match(mail[1].text, /11:00:00 至 .*11:00:45（持续 45 秒）/);
  assert.match(mail[1].text, /触发证据.*超时.*恢复证据.*HTTP 200 51 ms/s);
  assert.doesNotMatch(mail[1].text, /SECRET/);
});

test("backup flags rendered without arbitrary status or error text", async () => {
  const item = { openedAt: 0, signal: "backup" };
  const latestSamples = new Map([[item, {checks: {backup: {
    status: "down", lowSpace:true, stale:true, reason: "SECRET", error:"SECRET",
  }}}]]);
  const body = (await emailEvidence({ latestSamples }, item, "opened", 0)).join("\n");
  assert.match(body, /空间不足.*备份不够新/);
  assert.doesNotMatch(body, /SECRET/);
});
