import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { FeedbackInbox } from "./feedback.mjs";
import { Incidents } from "./incidents.mjs";
import { Monitor } from "./monitor.mjs";

const start = Date.parse("2026-12-01T00:00:00Z");
const at = offset => new Date(start + offset).toISOString();
const fresh = {
  id: "thread", status: "new", needsReply: true, createdAt: at(1), updatedAt: at(1),
  lastUserMessageAt: at(1), lastSupportMessageAt: null,
};

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), "ops-feedback-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const incidents = new Incidents(join(root, "alerts"), join(root, "state"));
  await incidents.load();
  const cli = {};
  const inbox = new FeedbackInbox({ incidents, origin: "https://example.test", cli, log() {}, now: () => start });
  const poll = update => inbox.poll({ items: [{ ...fresh, ...update }] });
  return { inbox, incidents, poll, cli };
}

test("old backlog is skipped; explicit resolution and follow-up are idempotent across reloads", async t => {
  const { incidents, poll, inbox } = await fixture(t);
  await poll({ createdAt: at(-5), lastUserMessageAt: at(-5) });
  assert.equal(incidents.records.size, 0);
  await poll({ createdAt: at(-5) });
  await poll({ status: "doing" });
  const first = incidents.active("feedback");
  await inbox.poll({ items: [] });
  await inbox.poll({ pendingReplies: 0 });
  assert.equal(first.state, "open");
  await poll({ status: "doing", needsReply: false, lastSupportMessageAt: at(2), updatedAt: at(2) });
  assert.equal(first.resolvedBy, "zook");
  await incidents.load();
  await poll({});
  assert.equal(incidents.records.size, 1);
  const next = { lastUserMessageAt: at(3), updatedAt: at(3) };
  await poll(next);
  await incidents.resolveFeedback(incidents.active("feedback").id, "leo");
  await incidents.load();
  await poll(next);
  assert.equal(incidents.active("feedback"), undefined);
  await poll({ lastUserMessageAt: at(4), updatedAt: at(4) });
  assert.equal(incidents.records.size, 3);
  await poll({ status: "done", lastUserMessageAt: at(4), updatedAt: at(5) });
  assert.equal(incidents.active("feedback"), undefined);
});

test("support reply and user follow-up between samples create one new episode", async t => {
  const { incidents, poll } = await fixture(t);
  await poll({});
  const first = incidents.active("feedback");
  await poll({ lastUserMessageAt: at(2), updatedAt: at(2) });
  assert.equal(incidents.records.size, 1);
  const next = { lastUserMessageAt: at(4), lastSupportMessageAt: at(3), updatedAt: at(4) };
  await poll(next);
  await poll(next);
  assert.equal(first.state, "resolved");
  assert.equal(incidents.records.size, 2);
  assert.notEqual(incidents.active("feedback").id, first.id);
});

test("sync follows read-only cursors; malformed or failed pages never close an incident", async t => {
  const { incidents, inbox, cli, poll } = await fixture(t);
  await poll({});
  const page = { items: [{ ...fresh, status: "done" }], nextCursor: "a+b" };
  cli.call = async () => { throw new Error("offline"); };
  await assert.rejects(inbox.poll(page), /offline/);
  await assert.rejects(poll({ status: "unrecognized", needsReply: false }), /Invalid/);
  assert.equal(incidents.active("feedback").state, "open");
  cli.call = async (method, url) => {
    assert.equal(method, "GET");
    assert.equal(url, "/api/v1/ops/feedback?cursor=a%2Bb");
    return { items: [{ ...fresh, id: "older" }], nextCursor: null };
  };
  await inbox.poll(page);
  assert.equal(incidents.active("feedback").feedbackId, "older");
  assert.equal(incidents.records.size, 2);
});

test("dashboard only gets summary counts", async t => {
  const { incidents } = await fixture(t);
  const monitor = new Monitor({ incidents });
  const data = { pendingReplies: 1, oldestPendingAt: at(1), items: [fresh], nextCursor: "cursor" };
  monitor.recordSamples({ feedback: { status: "ok", data } }, start);
  assert.equal(monitor.feedbackSample, data);
  assert.deepEqual(monitor.snapshot().checks.feedback.data, { pendingReplies: 1, oldestPendingAt: at(1) });
});
