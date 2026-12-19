import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { FileVault } from "./file-vault.mjs";

const exec = promisify(execFile);
const cli = fileURLToPath(new URL("./cli.mjs", import.meta.url));

test("ops uses feedback credentials only, including on refresh", async t => {
  const directory = await mkdtemp(join(tmpdir(), "zook-ops-test-"));
  const calls = [];
  const server = createServer((req, res) => {
    calls.push(req.url);
    res.setHeader("Content-Type", "application/json");
    if (req.url === "/api/v1/ops/sessions/refresh") {
      res.end(JSON.stringify({ role: "operator", accessToken: "wrong-role" }));
      return;
    }
    res.end(JSON.stringify({ ok: req.headers.authorization === "Bearer fixture" }));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => {
    server.close();
    await once(server, "close");
    await rm(directory, { recursive: true, force: true });
  });
  const origin = `http://127.0.0.1:${server.address().port}`;
  const run = (...args) => exec(process.execPath, [cli, "--origin", origin, "--profile", "ops", ...args],
    { env: { ...process.env, ZOOK_CLI_STATE: directory } });
  const vault = new FileVault({ origin, directory, name: "ops" });
  const save = value => vault.exclusive(() => vault.write(value));
  const session = { role: "feedback", accessToken: "fixture", refreshToken: "old",
    accessExpiresAt: new Date(Date.now() + 600000).toISOString() };
  await save({ ...session, role: "operator" });
  await assert.rejects(run("feedback"), /Unexpected Zook session role/);
  await save(session);
  assert.equal(JSON.parse((await run("feedback")).stdout).ok, true);
  await save({ ...session, accessExpiresAt: new Date(0).toISOString() });
  await assert.rejects(run("feedback"), /Unexpected Zook session role/);
  assert.equal((await vault.read()).role, "feedback");
  assert.deepEqual(calls, ["/api/v1/ops/feedback", "/api/v1/ops/sessions/refresh"]);
});
