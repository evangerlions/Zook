import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { backupProbe } from "./backup-probe.mjs";
import { deliveryChannels } from "./incidents.mjs";

test("backup reports outages, staleness, recovery and never copies arbitrary state", async t => {
  const dir = await mkdtemp(join(tmpdir(), "backup-probe-"));
  t.after(() => rm(dir, { recursive: true }));
  const path = join(dir, "status.json");
  const now = 10_000_000;
  assert.equal((await backupProbe(path, now)).status, "down");
  for (const state of [{lastSuccess: 1}, {lastSuccess: 10001}, {error: "private"}, {lowSpace: true}, {}]) {
    await writeFile(path, JSON.stringify({lastSuccess: 9999, ...state}));
    const result = await backupProbe(path, now);
    assert.equal(result.status, Object.keys(state).length ? "down" : "ok");
    assert.ok(!JSON.stringify(result).includes("private"));
  }
  assert.deepEqual(deliveryChannels({ signal: "backup" }), ["leo", "email"]);
  assert.deepEqual(deliveryChannels({ signal: "backup" }, "lark"), ["lark", "email"]);
});

test("throttled backup grace requires a live attempt, with a hard cutoff", async t => {
  const dir = await mkdtemp(join(tmpdir(), "backup-grace-"));
  t.after(() => rm(dir, { recursive: true }));
  const path = join(dir, "status.json");
  await writeFile(path, JSON.stringify({ lastSuccess: 100, attempt: 3700, running: true }));
  assert.equal((await backupProbe(path, 6100000)).status, "ok");
  assert.equal((await backupProbe(path, 6500000)).status, "down");
});

test("physical backups require a current base, files, WAL receiver and offsite copy", async t => {
  const dir = await mkdtemp(join(tmpdir(), "backup-wal-"));
  t.after(() => rm(dir, { recursive: true }));
  const path = join(dir, "status.json");
  const now = 200000;
  const check = async overrides => {
    await writeFile(path, JSON.stringify({schedule:"trial",lastSuccess:now-5000,
      lastPhysical:now-3600,lastBase:now-80000,...overrides}));
    return (await backupProbe(path,now*1000)).status;
  };
  assert.equal(await check({}), "ok");
  assert.equal(await check({schedule:"daily", lastSuccess:now-86000}), "ok");
  assert.equal(await check({waitingSince:now-100,lastBase:null,lastPhysical:null}), "ok");
  for (const state of [{lastBase:1}, {lastPhysical:1}, {pullError:"failed"},
    {lastSuccess:1}, {walWarning:true}, {filesIncomplete:true}]) {
    assert.equal(await check(state),"down");
  }
});
