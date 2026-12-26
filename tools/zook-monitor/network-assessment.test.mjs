import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Incidents } from "./incidents.mjs";
import { Monitor } from "./monitor.mjs";
import { assess, NetworkAssessment } from "./network-assessment.mjs";
import { leoPayload } from "./leo-notifications.mjs";

const online = "https://app.youwoai.net";
const ok = { status: "ok" };
const unknown = { status: "unknown" };
const down = { status: "down", reason: "timeout", ms: 3000 };
const outage = { process: down, appConfig: down, sql: unknown };
const normal = { process: ok, appConfig: ok, sql: ok };
const up = [ok, ok, down];
const offline = [down, ok, down];
const healthy = { domestic: up, global: up };
const local = { domestic: offline, global: offline };

test("regional quorum, unconfirmed failures and simultaneous outages", () => {
  for (const [group, key] of [["domestic", "networkDomestic"], ["global", "networkGlobal"]]) {
    const state = assess(outage, { ...healthy, [group]: offline }, unknown);
    assert.equal(state.signals[key], "down");
    assert.equal(state.signals.service, "unknown");
    assert.equal(state.emergencyAllowed, false);
  }
  const isolated = assess(outage, healthy, ok);
  assert.equal(isolated.signals.service, "down");
  assert.equal(isolated.reason, "public_path_failure");
  assert.equal(isolated.emergencyAllowed, false);
  assert.equal(assess(outage, healthy, unknown).emergencyAllowed, false);
  assert.equal(assess(outage, healthy, down).emergencyAllowed, true);
  const combined = assess(outage, local, down);
  assert.equal(combined.signals.service, "down");
  assert.equal(combined.emergencyAllowed, false);
  assert.equal(assess(normal, local, unknown).signals.service, "ok");
});

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), "zook-network-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const incidents = new Incidents(join(root, "alerts"), join(root, "state"));
  await incidents.load();
  const state = { now: Date.now(), fast: normal, controls: healthy, origin: unknown, samples: 0, remote: 0 };
  const network = new NetworkAssessment({
    network: async () => { state.samples++; return state.controls; },
    originProbe: async () => { state.remote++; return state.origin; },
  });
  const monitor = new Monitor({ incidents, network, origin: online, log() {}, now: () => state.now,
    fast: async () => state.fast, business: async () => ({ feedback: unknown, llm: unknown }) });
  async function ticks(count) {
    for (let n = 0; n < count; n++) {
      await monitor.tick();
      state.now += 15000;
    }
  }
  return { monitor, incidents, state, ticks };
}

test("repeat local blips create warnings only, recover, and survive reload", async t => {
  const { monitor, incidents, state, ticks } = await fixture(t);
  await ticks(4);
  assert.deepEqual([state.samples, state.remote], [1, 0]);
  for (const duration of [8, 6]) {
    state.fast = outage;
    state.controls = local;
    await ticks(duration);
    assert.equal(monitor.signals.service, "unknown");
    assert.equal(incidents.active("service"), undefined);
    const alert = incidents.active("networkLocal");
    assert.equal(alert.severity, "warning");
    const payload = await leoPayload(incidents, alert, "opened", state.now);
    assert.match(payload.summary, /CN 1\/3, Global 1\/3/);
    assert.equal(payload.evidence.checks.network.data.emergencyAllowed, false);
    await incidents.load();
    state.fast = normal;
    state.controls = healthy;
    await ticks(3);
    assert.equal(incidents.active("networkLocal"), undefined);
  }
  assert.equal(state.remote, 14);
  assert.equal(incidents.records.size, 2);
});

test("unknown never closes a real outage; fresh samples required for recovery", async t => {
  const { incidents, state, ticks } = await fixture(t);
  state.fast = outage;
  state.origin = down;
  await ticks(3);
  const alert = incidents.active("service");
  assert.equal(alert.severity, "critical");
  state.origin = unknown;
  state.controls = local;
  await ticks(3);
  assert.equal(alert.state, "open");
  state.fast = normal;
  state.controls = healthy;
  await ticks(3);
  assert.equal(alert.state, "resolved");
});

test("cached checks never count as new strikes; history drops old samples", async t => {
  const { monitor, incidents, state, ticks } = await fixture(t);
  state.controls = { ...healthy, global: offline };
  await ticks(8);
  assert.equal(incidents.active("networkGlobal"), undefined);
  await ticks(1);
  assert.ok(incidents.active("networkGlobal"));
  state.now += 1800000;
  await ticks(1);
  assert.equal(monitor.network.history.length, 1);
});

test("isolated config timeout defers critical, recovers silently, then escalates persistent loss", async t => {
  const { incidents, state, ticks, monitor } = await fixture(t);
  state.origin = { status: "ok", process: ok, appConfig: ok };
  state.fast = { ...normal, appConfig: down };
  await ticks(11);
  assert.equal(incidents.active("service"), undefined);
  assert.equal(monitor.latest.appConfig.reason, "timeout");
  state.fast = normal;
  await ticks(3);
  assert.equal(incidents.latest().length, 0);
  state.fast = { ...normal, appConfig: down };
  await ticks(12);
  assert.equal(incidents.active("service").severity, "critical");
  assert.equal(monitor.network.latest.emergencyAllowed, false);
  state.fast = normal;
  await ticks(3);
  assert.equal(incidents.active("service"), undefined);
});

test("confirmed failures and ambiguous origin are not delayed by the isolated timeout rule", async t => {
  for (const [fast, origin] of [
    [{ ...normal, appConfig: down }, down],
    [{ ...normal, appConfig: down }, unknown],
    [{ ...normal, appConfig: down, sql: down }, ok],
    [{ ...normal, appConfig: { ...down, httpStatus: 503 } }, ok],
    [{ ...normal, appConfig: { status: "down", reason: "invalid_response" } }, ok],
    [{ ...normal, process: down }, ok],
  ]) {
    const f = await fixture(t);
    Object.assign(f.state, { fast, origin });
    await f.ticks(3);
    assert.equal(f.incidents.active("service")?.severity, "critical");
  }
});
