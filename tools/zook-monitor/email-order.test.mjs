import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { Incidents } from "./incidents.mjs";
import { Notifications } from "./notifications.mjs";

async function fixture(t, signal = "service") {
  const dir = await mkdtemp(join(tmpdir(), "email-order-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const incidents = new Incidents(join(dir, "alerts"), join(dir, "state"));
  await incidents.load();
  const now = Date.parse("2026-12-20T00:00:00Z");
  const item = await incidents.open(signal, {}, now);
  const mail = [];
  const transports = { email: async message => mail.push(message) };
  const queue = new Notifications({ incidents, transports, now: () => now, log() {} });
  return { incidents, item, now, mail, transports, queue };
}

test("failed opening merges into recovery even after restart and summary retry", async t => {
  const { incidents, item, now, mail, queue, transports } = await fixture(t);
  transports.email = async () => { throw new Error("offline"); };
  await queue.drainStandard();
  await incidents.resolve(item, {}, now + 5000);
  queue.now = () => now + 5000;
  await queue.drainStandard();
  await incidents.load();
  transports.email = async message => mail.push(message);
  const restarted = new Notifications({ incidents, transports, now: () => now + 31000, log() {} });
  await restarted.drainStandard();
  assert.deepEqual(mail, []);
  restarted.now = () => now + 35000;
  await restarted.drainStandard();
  await incidents.load();
  restarted.now = () => now + 90000;
  await restarted.drainStandard();
  assert.equal(mail.length, 1);
  assert.match(mail[0].subject, /resolved/);
  assert.match(mail[0].text, /00:00:00\.000Z/);
  assert.match(mail[0].text, /00:00:05\.000Z/);
  assert.equal(incidents.records.get(item.id).deliveries["opened:email"].deliveredAt, undefined);
});

test("an in-flight opening must settle before recovery is sent", async t => {
  const { incidents, item, now, mail, queue, transports } = await fixture(t);
  const started = Promise.withResolvers();
  const finish = Promise.withResolvers();
  transports.email = async message => {
    if (message.subject.endsWith("opened")) {
      started.resolve();
      await finish.promise;
    }
    mail.push(message);
  };
  const sending = queue.drainStandard();
  await started.promise;
  await incidents.resolve(item, {}, now + 1000);
  await queue.drainStandard();
  assert.deepEqual(mail, []);
  finish.resolve();
  await sending;
  await queue.drainStandard();
  assert.deepEqual(mail.map(m => m.subject.split(" ").at(-1)), ["opened", "resolved"]);
});

test("already delivered recovery never replays opening from legacy state", async t => {
  const { incidents, item, now, mail, queue } = await fixture(t);
  item.deliveries["opened:email"] = { attempts: 2, nextAt: now };
  item.deliveries["resolved:email"] = { done: true, attempts: 1, deliveredAt: now };
  await incidents.resolve(item, {}, now);
  await queue.drainStandard();
  assert.deepEqual(mail, []);
});

test("backup still sends both emails when the alert was delivered", async t => {
  const { incidents, item, now, mail, queue } = await fixture(t, "backup");
  await queue.drainStandard();
  await incidents.resolve(item, {}, now + 5000);
  await queue.drainStandard();
  assert.deepEqual(mail.map(m => m.subject), ["[Zook warning] backup opened", "[Zook warning] backup resolved"]);
});

test("recovery during the opening reservation prevents stale SMTP submission", async t => {
  const { incidents, item, now, mail, queue } = await fixture(t);
  const save = incidents.save.bind(incidents);
  let resolved = false;
  incidents.save = async record => {
    await save(record);
    if (!resolved) {
      resolved = true;
      await incidents.resolve(item, {}, now + 1000);
    }
  };
  await queue.drainStandard();
  await queue.drainStandard();
  assert.equal(mail.length, 1);
  assert.match(mail[0].subject, /resolved/);
  assert.match(mail[0].text, /Opened: .*00:00:00\.000Z/);
});
