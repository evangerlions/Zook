import assert from "node:assert/strict";
import { chmod, mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { FileVault } from "./file-vault.mjs";
import { ZookClient } from "./client.mjs";

test("independent CLI processes share one private refresh per profile and origin", async t => {
  const directory = await mkdtemp(join(tmpdir(), "zook-session-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const origin = "https://example.test";
  const profile = { origin, directory, name: "monitor" };
  const vault = new FileVault(profile);
  assert.equal(await vault.read(), null);
  await vault.exclusive(() => vault.write({ refreshToken: "old" }));
  let refreshes = 0;
  const transport = async () => {
    refreshes++;
    return Response.json({ data: { accessToken: "new", accessExpiresAt: new Date(Date.now() + 600000).toISOString() } });
  };
  const clients = [vault, new FileVault(profile)].map(store => new ZookClient({ origin, vault: store, transport }));
  assert.deepEqual(await Promise.all(clients.map(client => client.token())), ["new", "new"]);
  assert.equal(refreshes, 1);
  assert.equal((await stat(vault.directory)).mode & 0o777, 0o700);
  assert.equal((await stat(vault.path)).mode & 0o777, 0o600);
  assert.equal(await new FileVault({ ...profile, name: "operator" }).read(), null);
  assert.equal(await new FileVault({ ...profile, origin: "https://dev.example.test" }).read(), null);
  await chmod(vault.path, 0o644);
  await assert.rejects(vault.read(), /private/);
  await vault.exclusive(() => vault.clear());
  assert.equal(await vault.read(), null);
});
