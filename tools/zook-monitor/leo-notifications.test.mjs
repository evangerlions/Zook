import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Incidents, deliveryChannels } from "./incidents.mjs";
import { Notifications, leoTransport } from "./notifications.mjs";

test("signs exact UTF-8 JSON and rejects non-2xx", async () => {
  const payload = { event: "opened", summary: "异常：中文", evidence: { n: 2 } };
  for (const status of [204, 302, 503]) {
    const send = leoTransport({ url: "http://127.0.0.1:8644/fake", secret: "fake" }, async (url, options) => {
      assert.equal(options.method, "POST");
      assert.equal(options.redirect, "error");
      assert.equal(options.headers["Content-Type"], "application/json");
      assert.equal(options.body, JSON.stringify(payload));
      const stamp = options.headers["X-Webhook-Timestamp"];
      assert.ok(Math.abs(Date.now() / 1000 - Number(stamp)) < 2);
      const mac = createHmac("sha256", "fake").update(stamp + "." + options.body).digest("hex");
      assert.equal(options.headers["X-Webhook-Signature-V2"], mac);
      return new Response(null, { status });
    });
    if (status === 204) await send(payload);
    else await assert.rejects(send(payload), /Leo rejected/);
  }
});

const sample = { sql: { status: "down", count: 1 } };
async function setup(t) {
  const dir = await mkdtemp(join(tmpdir(), "leo-notify-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const now = Date.now();
  const incidents = new Incidents(join(dir, "alerts"), join(dir, "state"));
  await incidents.load();
  const leo = [], lark = [], email = [], logs = [];
  const transports = { leo: p => leo.push(p), lark: p => lark.push(p), email: p => email.push(p) };
  const options = { incidents, transports, log: event => logs.push(event), now: () => now };
  const drain = async (offset = 0) => {
    await new Notifications({ ...options, now: () => now + offset }).drain();
  };
  const rule = { id: "db", signal: "sql", severity: "warning", note: "test",
    maxDurationMs: 1000, maxOccurrencesPerHour: 1, createdAt: now - 1, expiresAt: now + 60000 };
  const setRule = changes => writeFile(join(dir, "suppress.json"), JSON.stringify([{ ...rule, ...changes }]));
  return { now, incidents, leo, lark, email, logs, drain, setRule, transports };
}

test("short recovery suppressed once; next occurrence escalates and resolves", async t => {
  const s = await setup(t);
  await s.setRule();
  const first = await s.incidents.open("sql", sample, s.now);
  await s.drain();
  await s.incidents.resolve(first, {}, s.now + 1000);
  await s.drain(1000);
  await s.incidents.load();
  await s.drain(1001);
  assert.equal(s.logs.filter(x => x === "notification_suppressed").length, 1);
  assert.equal(s.lark.length, 0);
  assert.deepEqual(s.leo, []);
  const next = await s.incidents.open("sql", sample, s.now + 1100);
  await s.drain(1100);
  await s.incidents.resolve(next, {}, s.now + 1200);
  await s.drain(1200);
  assert.deepEqual(s.leo.map(p => p.event), ["escalated", "resolved"]);
});

test("duration threshold uses fresh sample; persisted escalation survives reload", async t => {
  const s = await setup(t);
  await s.setRule();
  const i = await s.incidents.open("sql", sample, s.now);
  await s.drain(1000);
  assert.equal(s.leo.length, 0);
  await s.incidents.addContext(i, { sql: { status: "down", count: 9 } }, s.now + 1001);
  await s.drain(1001);
  await s.incidents.load();
  await s.drain(2000);
  assert.equal(s.leo.length, 1);
  assert.equal(s.leo[0].event, "escalated");
  assert.equal(s.leo[0].incident.durationMs, 1001);
  assert.equal(s.leo[0].evidence.checks.sql.count, 9);
});

test("critical bypasses suppression; pending warning upgrades once", async t => {
  const s = await setup(t);
  await s.setRule();
  const i = await s.incidents.open("sql", sample, s.now);
  await s.drain();
  i.severity = "critical";
  await s.drain(10);
  await s.drain(20);
  await s.incidents.open("service", sample, s.now + 30);
  await s.drain(30);
  assert.deepEqual(s.leo.map(p => p.event), ["escalated", "opened"]);
  assert.equal(s.email.length, 2);
});

test("expiry, invalid severity and missing rules deliver normally", async t => {
  const s = await setup(t);
  await s.setRule({ expiresAt: s.now + 10 });
  await s.incidents.open("sql", sample, s.now);
  await s.drain();
  await s.drain(10);
  assert.equal(s.leo[0].event, "opened");
  await s.setRule({ severity: "critical" });
  await s.incidents.open("sql", sample, s.now + 11);
  await s.drain(11);
  assert.equal(s.leo[1].event, "opened");
});

test("feedback retries opened before resolved; no direct Lark delivery", async t => {
  const s = await setup(t);
  const feedback = await s.incidents.open("feedback", {}, s.now, "test-id");
  s.transports.leo = () => { throw new Error("offline"); };
  await s.drain();
  s.transports.leo = p => s.leo.push(p);
  await s.drain(29999);
  assert.equal(s.leo.length, 0);
  await s.drain(30000);
  assert.deepEqual(s.leo.map(p => p.event), ["opened"]);
  await s.incidents.resolveFeedback(feedback.id, "leo");
  await s.drain(31000);
  await s.drain(32000);
  assert.deepEqual(s.leo.map(p => p.event), ["opened", "resolved"]);
  assert.equal(s.leo[0].incident.feedbackId, "test-id");
  assert.equal(s.lark.length, 0);
  assert.equal(s.email.length, 0);
});

test("one-hour boundary excludes old incidents; overlapping warnings count immediately", async t => {
  const s = await setup(t);
  const old = await s.incidents.open("sql", sample, s.now - 3600000);
  await s.incidents.resolve(old, {}, s.now - 3599999);
  await s.drain();
  s.leo.length = 0;
  await s.setRule();
  await s.incidents.open("sql", sample, s.now);
  await s.drain();
  assert.equal(s.leo.length, 0);
  await s.incidents.open("sql", sample, s.now + 1);
  await s.drain(1);
  assert.deepEqual(s.leo.map(p => p.event), ["escalated", "escalated"]);
});

test("legacy recovery is skipped only by Leo and invalid JSON fails open", async t => {
  const s = await setup(t);
  const old = await s.incidents.open("service", sample, s.now);
  await s.incidents.resolve(old, {}, s.now);
  await writeFile(join(s.incidents.stateRoot, "..", "suppress.json"), "{");
  await s.incidents.open("sql", sample, s.now);
  const notifications = new Notifications({
    incidents: s.incidents, transports: s.transports, legacyResolved: new Set([old.id]),
    log: event => s.logs.push(event),
  });
  await notifications.drain();
  assert.equal(s.email.length, 1); // Combined summary for the unsent opening.
  assert.equal(s.lark.length, 0);
  assert.deepEqual(s.leo.map(p => p.incident.signal), ["sql"]);
  assert.ok(s.logs.includes("suppress_rules_invalid"));
});

test("warnings route to Leo only and critical alerts also send email", async t => {
  assert.deepEqual(deliveryChannels({ severity: "warning" }), ["leo"]);
  assert.deepEqual(deliveryChannels({ severity: "critical" }), ["leo", "email"]);
  const s = await setup(t);
  const incident = await s.incidents.open("service", sample, s.now);
  await s.drain();
  await s.incidents.resolve(incident, {}, s.now + 1000);
  await s.drain(1000);
  assert.deepEqual(s.leo.map(item => item.event), ["opened", "resolved"]);
  assert.equal(s.email.length, 2);
  assert.equal(s.lark.length, 0);
});
