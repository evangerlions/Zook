import assert from "node:assert/strict";
import { mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createAdminServer } from "../../apps/admin-web/server.ts";

test("LightTick public pages expose only installed approved documents even when Grow is disabled", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "lighttick-public-pages-"));
  t.after(() => rm(root, { force: true, recursive: true }));
  await writeFile(join(root, "privacy.html"), "<h1>Approved privacy policy for test</h1>");
  await symlink(join(root, "privacy.html"), join(root, "support.html"));
  const server = createAdminServer({ growEnabled: false, lighttickPublicRoot: root });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const address = server.address();
  assert(address && typeof address === "object");
  const base = "http://127.0.0.1:" + address.port;

  const privacy = await fetch(base + "/legal/lighttick/privacy");
  assert.equal(privacy.status, 200);
  assert.match(privacy.headers.get("content-security-policy") ?? "", /script-src 'none'/);
  assert.equal(await privacy.text(), "<h1>Approved privacy policy for test</h1>");
  const head = await fetch(base + "/legal/lighttick/privacy", { method: "HEAD" });
  assert.equal(head.status, 200);
  assert.equal(await head.text(), "");
  assert.equal((await fetch(base + "/legal/lighttick/terms")).status, 503);
  assert.equal((await fetch(base + "/support/lighttick")).status, 503);
  assert.equal((await fetch(base + "/legal/lighttick/privacy/extra")).status, 404);
  const post = await fetch(base + "/legal/lighttick/privacy", { method: "POST" });
  assert.equal(post.status, 405);
  assert.equal(post.headers.get("allow"), "GET, HEAD");
});
