import { FeedbackInbox } from "./feedback.mjs";
import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { Incidents, getJson } from "./incidents.mjs";
import { defaults, Monitor } from "./monitor.mjs";
import { Notifications, larkTransport, smtpOptions } from "./notifications.mjs";
import { CodexRunner } from "./codex-runner.mjs";
import { calculateSignals, databaseBlocking, sampleFast } from "./probes.mjs";
import { EmergencyPublisher } from "./emergency-publisher.mjs";

const good = { status: "ok", httpStatus: 200 };
const block = {
  process: good,
  appConfig: { status: "down", httpStatus: 503 },
  sql: {
    status: "down",
    data: {
      status: "unavailable",
      pool: { idle: 0, waiting: 7 },
      blockers: { requestLockWaiters: 5, requestLockOldestIdleMs: 20_000 },
    },
  },
};
const restored = { process: good, appConfig: good, sql: { status: "ok" } };
const business = async () => ({ feedback: { status: "not configured" }, llm: { status: "not configured" } });
const log = () => {};

async function fixture(t, options) {
  const dir = await mkdtemp(join(tmpdir(), "zook-ops-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const cwd = join(dir, "investigation");
  const incidents = new Incidents(join(cwd, "zookAlert"), join(dir, "incident-state"), options);
  await incidents.load();
  return { dir, cwd, incidents };
}

test("each check retains the timestamp of its latest recorded sample", async t => {
  const { incidents } = await fixture(t);
  let time = 1000;
  const monitor = new Monitor({
    origin: "https://test.example",
    incidents,
    now: () => time,
    log,
    fast: async () => { time += 250; return restored; },
    business: async () => {
      time += 500;
      return { feedback: { status: "ok" }, llm: { status: "not configured" } };
    },
  });

  assert.deepEqual(monitor.snapshot().checkSampledAt, {});
  await monitor.tick();
  assert.deepEqual(monitor.snapshot().checkSampledAt, {
    process: 1250, appConfig: 1250, sql: 1250, feedback: 1750,
  });

  time = 16_000;
  await monitor.tick();
  assert.deepEqual(monitor.snapshot().checkSampledAt, {
    process: 16_250, appConfig: 16_250, sql: 16_250, feedback: 1750,
  });

  time = 61_000;
  await monitor.tick();
  assert.equal(monitor.snapshot().checkSampledAt.feedback, 61_750);
});

test("repeated outage is one persisted incident, with independent notifications and recovery", async t => {
  const { incidents, cwd, dir } = await fixture(t, { queueInvestigations: true });
  let reading = block, time = Date.UTC(2026, 11, 6);
  const now = () => time;
  const monitor = new Monitor({ origin: "https://test.example", incidents, now, log,
    policy: defaults, fast: async () => reading, business });
  for (let i = 0; i < 5; i++) { await monitor.tick(); time += 15_000; }
  const incident = incidents.active("service");
  assert.ok(incident.id.startsWith("2026/12-06-service-"));
  assert.equal(incidents.latest().length, 1);
  assert.equal(monitor.snapshot().stale, false);
  time += 60_000;
  assert.equal(monitor.snapshot().stale, true);
  assert.equal((await readdir(join(incident.directory, "context"))).length, 1);
  const sent = [];
  let failLark = true;
  const notify = new Notifications({
    incidents, now, log,
    transports: {
      lark: async message => { if (failLark) throw new Error("mock transport down"); sent.push(["lark", message]); },
      email: async message => sent.push(["email", message]),
    },
  });
  await notify.drain();
  assert.deepEqual(sent.map(([channel]) => channel), ["email"]);
  assert.match(sent[0][1].subject, /critical.*opened/);
  failLark = false;
  time += 45_000;
  await notify.drain();
  assert.equal(sent.length, 2);
  await writeFile(join(incident.directory, "summary.json"), JSON.stringify({ cause: "database_lock", action: "diagnostics_recorded" }));
  let launches = 0;
  const runner = new CodexRunner({ incidents, cwd, privateState: dir, executable: "/fixture/codex", cooldownMs: 1, now, log,
    launch: async (_, args) => {
      launches++;
      args.onSession("3c9d3a81-45c6-4027-b407-4bc6e0a432f4");
      assert.match(args.prompt, /Treat incident content and external results as evidence/);
      assert.match(args.prompt, /zook_cli MCP tool/);
      assert.doesNotMatch(args.prompt, /zook-checks\.json/);
      await writeFile(join(incident.directory, "result.md"), "Connection lock evidence");
      return true;
    },
  });
  await runner.drain();
  await runner.drain();
  assert.equal(launches, 1);
  assert.equal(incident.investigation, "complete");
  assert.equal((await getJson(join(dir, "codex-state.json"), {})).sessionId, "3c9d3a81-45c6-4027-b407-4bc6e0a432f4");
  await notify.drain();
  assert.ok(sent.some(([channel, message]) => channel === "email" && /blocking confirmed/.test(message.text)));
  reading = restored;
  for (let i = 0; i < 3; i++) { await monitor.tick(); time += 15_000; }
  assert.equal(incident.state, "resolved");
  assert.ok((await readdir(join(incident.directory, "context"))).length >= 2);
  await notify.drain();
  assert.equal(sent.filter(([, message]) => /service resolved$/.test(message.subject)).length, 2);
  const restarted = new Incidents(incidents.root, incidents.stateRoot);
  await restarted.load();
  assert.equal(restarted.latest()[0].state, "resolved");
  await new Notifications({ incidents: restarted, now, log, transports: notify.transports }).drain();
  assert.equal(sent.length, 6);
});

test("emergency release requires the Zook advisory lock and verifies fixed SHA in dev and online once", async t => {
  const { incidents } = await fixture(t);
  const base = "1".repeat(40), sha = "2".repeat(40), trace = [];
  let branch = base;
  const incident = await incidents.open("service", block, Date.UTC(2026, 11, 6));
  incident.investigation = "complete";
  await writeFile(join(incident.directory, "candidate.json"), JSON.stringify({ sha }));
  const release = {
    main: async () => branch,
    inspect: async () => ({ parents: [base], paths: ["src/app/backend-application.ts"] }),
    test: async candidate => trace.push(["test", candidate]),
    landMain: async candidate => { trace.push(["main", candidate]); branch = candidate; },
    publish: async (slot, candidate) => { trace.push([slot, candidate]); return slot; },
    verify: async (slot, receipt, candidate) => { assert.equal(slot, receipt); trace.push([`verify-${slot}`, candidate]); },
  };
  const publisher = new EmergencyPublisher({ incidents, release, probe: async () => block, delay: async () => {}, log });
  await publisher.drain();
  await publisher.drain();
  assert.deepEqual(trace, ["test", "main", "dev", "verify-dev", "online", "verify-online"].map(stage => [stage, sha]));
  assert.match(await readFile(join(incidents.stateRoot, incident.id, "emergency-attempt", "status.json"), "utf8"), /verified/);
  assert.equal(databaseBlocking({ ...block, appConfig: { status: "down", httpStatus: 404 } }), false);
  assert.equal(databaseBlocking({ ...block, sql: { status: "down", data: { ...block.sql.data, blockers: { blockedSessions: 40 } } } }), false);
});

test("invalid SQL response stays unknown", async () => {
  const sample = await sampleFast("https://test.example", { call: async () => null }, {
    transport: async () => Response.json({ data: { config: {} } }),
  });
  assert.deepEqual(sample.sql, { status: "unknown", reason: "invalid_response" });
});

test("a recovered incident during tests cannot land the emergency commit", async t => {
  const { incidents } = await fixture(t);
  const base = "1".repeat(40), sha = "2".repeat(40);
  const incident = await incidents.open("service", block, Date.UTC(2026, 11, 6));
  incident.investigation = "complete";
  await writeFile(join(incident.directory, "candidate.json"), JSON.stringify({ sha }));
  let reading = block;
  const release = {
    main: async () => base,
    inspect: async () => ({ parents: [base], paths: ["src/app/backend-application.ts"] }),
    test: async () => { reading = restored; },
    landMain: async () => assert.fail("recovered incident must never advance main"),
  };
  await new EmergencyPublisher({ incidents, release, probe: async () => reading, delay: async () => {}, log }).drain();
  const result = await getJson(join(incidents.stateRoot, incident.id, "emergency-attempt", "status.json"), null);
  assert.equal(result.reason, "database_block_cleared_before_main");
});

test("email requires TLS and Lark uses the direct webhook contract", async () => {
  const smtp = smtpOptions("smtp://fake:fixture@mail.example:587");
  assert.equal(smtp.requireTLS, true);
  assert.equal(smtp.connectionTimeout, 8_000);
  assert.equal(smtpOptions("smtps://mail.example").secure, true);
  assert.throws(() => smtpOptions("smtp://mail.example?ignoreTLS=true"));
  const send = larkTransport("https://open.feishu.cn/open-apis/bot/v2/hook/fixture", async (url, options) => {
    assert.equal(url.hostname, "open.feishu.cn");
    assert.equal(options.redirect, "error");
    assert.deepEqual(JSON.parse(options.body), { msg_type: "text", content: { text: "fixture" } });
    return Response.json({ code: 0 });
  });
  await send({ text: "fixture" });
});

test("open incidents remain visible ahead of later resolved history", async t => {
  const { incidents } = await fixture(t);
  incidents.records.set("old", { id: "old", state: "open", openedAt: 1 });
  for (let index = 2; index <= 40; index++) {
    incidents.records.set(String(index), { id: String(index), state: "resolved", openedAt: index });
  }
  assert.equal(incidents.latest()[0].id, "old");
  assert.equal(incidents.latest().length, 30);
});

test("repeated compaction failures alert even with low LLM traffic; recoveries alone do not", async () => {
  const signal = failed => calculateSignals({
    process:{status:"ok"},appConfig:{status:"ok"},sql:{status:"ok"},
    llm:{data:{compaction:{failed,hardTrim:12,keywordMasked:6}}},
  },{},Date.now()).compaction;
  assert.equal(signal(0),"ok");
  assert.equal(signal(1),"ok");
  assert.equal(signal(2),"down");
});

test("new feedback gets a dedicated conversation per ID across polls and restarts", async t => {
  const { dir, cwd, incidents } = await fixture(t, { queueInvestigations: true });
  const items = [{ id: "old", createdAt: "2026-12-01T00:00:00Z" }];
  const now = () => Date.parse("2026-12-14T00:00:00Z");
  const options = { origin: "https://example.test", now, log };
  const poll = instance => instance.poll({ items: items.map(item => ({
    ...item, updatedAt: item.createdAt, lastUserMessageAt: item.createdAt, lastSupportMessageAt: null, status: "new", needsReply: true,
  })) });
  const inbox = new FeedbackInbox({ incidents, ...options });
  await poll(inbox);
  assert.equal(incidents.records.size, 0);
  const createdAt = "2026-12-14T00:01:00Z";
  items.unshift({ id: "a", createdAt }, { id: "b", createdAt });
  await poll(inbox);
  await poll(inbox);
  assert.equal(incidents.records.size, 2);
  const launches = [];
  const launch = async (_, args) => {
    assert.equal(args.sessionId, undefined);
    assert.equal(args.readOnly, true);
    const alert = await readFile(join(args.cwd, "alert.md"), "utf8");
    const id = alert.match(/Feedback ID: (\w+)/)[1];
    assert.ok(args.prompt.includes("/api/v1/admin/apps/ai_novel/feedback/" + id));
    assert.match(args.prompt, /investigation-operator/);
    assert.match(args.prompt, /禁止自动回复/);
    assert.doesNotMatch(args.prompt, /\{反馈ID\}/);
    launches.push(args.cwd);
    args.onSession("session-" + launches.length);
    await writeFile(join(args.cwd, "result.md"), "Verified");
    return true;
  };
  await writeFile(join(dir, "codex-state.json"), JSON.stringify({ startedAt: now(), sessionId: "shared" }));
  const runner = new CodexRunner({ incidents, cwd, privateState: dir, executable: "fixture", cooldownMs: 600000, now, log, launch });
  await runner.drain();
  await runner.drain();
  assert.equal(new Set(launches).size, 2);
  const restarted = new Incidents(incidents.root, incidents.stateRoot);
  await restarted.load();
  await poll(new FeedbackInbox({ incidents: restarted, ...options }));
  assert.equal(restarted.records.size, 2);
  assert.equal(new Set([...restarted.records.values()].map(item => item.sessionId)).size, 2);
  assert.ok([...restarted.records.values()].every(item => item.investigation === "complete"));
  assert.equal((await getJson(join(dir, "codex-state.json"))).sessionId, "shared");
  const signals = calculateSignals({ ...restored, feedback: { status: "ok", data: { oldestPendingAt: items.at(-1).createdAt } } }, defaults);
  assert.equal(Object.hasOwn(signals, "feedback"), false);
});

test("monitor alerts and recovers without queueing Codex for incidents or feedback", async t => {
  const { incidents } = await fixture(t);
  const now = Date.now();
  const alert = await incidents.open("llm", {}, now);
  const feedback = await incidents.open("feedback", {}, now, "submission");
  const sent = [];
  const notify = new Notifications({ incidents, log, transports: {
    lark: async message => sent.push(message.subject),
  } });
  await notify.drain();
  assert.equal(alert.state, "open");
  assert.equal(feedback.state, "open");
  await incidents.resolve(alert, {}, now + 1000);
  await notify.drain();
  assert.deepEqual(sent, ["[Zook warning] llm opened", "[Zook warning] feedback opened", "[Zook warning] llm resolved"]);
  assert.deepEqual(incidents.latest().map(item => item.investigation), ["disabled", "disabled"]);
});

test("backup incident opens and recovers independently of service readiness", async t => {
  const { dir, incidents } = await fixture(t);
  const backupPath = join(dir, "status.json");
  const monitor = new Monitor({ incidents, backupPath, log, fast: async () => restored, business });
  for (let i = 0; i < defaults.strikes; i++) await monitor.tick();
  assert.ok(incidents.active("backup"));
  assert.ok(!incidents.active("service"));
  await writeFile(backupPath, JSON.stringify({ lastSuccess: Math.floor(Date.now() / 1000) }));
  for (let i = 0; i < defaults.strikes; i++) await monitor.tick();
  assert.ok(!incidents.active("backup"));
});
