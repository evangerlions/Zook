import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { once } from "node:events";
import { CodexRunner } from "./codex-runner.mjs";
import { dashboard } from "./http.mjs";
import { Incidents, getJson } from "./incidents.mjs";

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), "feedback-resolve-"));
  const incidents = new Incidents(join(dir, "alerts"), join(dir, "state"));
  await incidents.load();
  const server = dashboard({ incidents, assets: dir, monitor: { snapshot: () => ({ incidents: incidents.latest() }) },
    readiness: () => ({}) });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => {
    server.close();
    await once(server, "close");
    await rm(dir, { recursive: true, force: true });
  });
  const base = `http://127.0.0.1:${server.address().port}/monitor`;
  const post = (payload, headers = {}) => fetch(base + "/incident/resolve", {
    method: "POST", headers: { "Content-Type": "application/json", ...headers },
    body: typeof payload === "string" ? payload : JSON.stringify(payload),
  });
  return { incidents, post, base };
}

test("feedback stays open until explicit resolution; retries preserve first actor and time", async t => {
  const { incidents, post, base } = await fixture(t);
  const item = await incidents.open("feedback", {}, Date.now(), "feedback-test");
  const id = item.id;
  assert.equal(item.state, "open");
  assert.equal(item.resolvedAt, undefined);
  await incidents.load();
  assert.equal(incidents.records.get(id).state, "open");
  const response = await post({ id, by: "leo" });
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.state, "resolved");
  assert.equal(result.resolvedBy, "leo");
  assert.ok(result.resolvedAt >= item.openedAt);
  assert.deepEqual(await (await post({ id, by: "other" })).json(), result);
  await incidents.load();
  const detail = await (await fetch(base + "/incident?id=" + encodeURIComponent(id))).json();
  const status = await (await fetch(base + "/status")).json();
  for (const record of [detail, status.incidents[0], await getJson(join(item.directory, "status.json"))]) {
    assert.equal(record.resolvedBy, "leo");
    assert.equal(record.resolvedAt, result.resolvedAt);
  }
  assert.equal(detail.context.length, 1);
});

test("invalid requests cannot resolve probes or other resources", async t => {
  const { incidents, post, base } = await fixture(t);
  const item = await incidents.open("service", {}, Date.now());
  const body = { id: item.id, by: "leo" };
  assert.equal((await post("{")).status, 400);
  assert.equal((await post({ ...body, by: " " })).status, 400);
  assert.equal((await post({ ...body, id: "missing" })).status, 404);
  assert.equal((await post(body)).status, 409);
  assert.equal((await post(body, { Origin: "https://example.net" })).status, 403);
  assert.equal((await post(body, { "Content-Type": "text/plain" })).status, 415);
  assert.equal((await post("x".repeat(5000))).status, 413);
  assert.equal((await fetch(base + "/status", { method: "POST" })).status, 403);
  assert.equal(item.state, "open");
  await incidents.resolve(item, {}, Date.now());
  assert.equal(item.state, "resolved");
});

test("an investigation report does not close feedback; simultaneous resolutions agree", async t => {
  const { incidents, post } = await fixture(t);
  incidents.queueInvestigations = true;
  const item = await incidents.open("feedback", {}, Date.now(), "feedback-queued");
  const runner = new CodexRunner({ incidents, privateState: incidents.stateRoot });
  await writeFile(join(item.directory, "result.md"), "Investigation only");
  assert.ok(await runner.recordResult(item));
  assert.equal(item.investigation, "complete");
  assert.equal(item.state, "open");
  const results = await Promise.all(["leo", "bruce"].map(async by => {
    const response = await post({ id: item.id, by });
    assert.equal(response.status, 200);
    return response.json();
  }));
  assert.deepEqual(results[0], results[1]);
  assert.ok(["leo", "bruce"].includes(results[0].resolvedBy));
  await incidents.load();
  assert.equal(incidents.records.get(item.id).resolvedBy, results[0].resolvedBy);
});
