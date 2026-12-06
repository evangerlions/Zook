import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { copyFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import test from "node:test";
import { ReleaseAdapter } from "./release-adapter.mjs";

const execute = promisify(execFile);
const git = async (cwd, ...args) => (await execute("git", args, {
  cwd,
  env: { ...process.env, GIT_AUTHOR_NAME: "Fixture", GIT_AUTHOR_EMAIL: "fixture@example.test",
    GIT_COMMITTER_NAME: "Fixture", GIT_COMMITTER_EMAIL: "fixture@example.test" },
})).stdout.trim();

test("canonical release scripts keep the verified source pinned on two disposable remotes", async t => {
  const root = await mkdtemp(join(tmpdir(), "zook-release-fixture-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const repo = join(root, "publisher"), candidate = join(root, "candidate");
  const origin = join(root, "origin.git"), gitee = join(root, "gitee.git");
  for (const remote of [origin, gitee]) await git(root, "init", "--bare", "--initial-branch=main", remote);
  await git(root, "init", "--initial-branch=main", repo);
  await git(repo, "config", "user.name", "Fixture");
  await git(repo, "config", "user.email", "fixture@example.test");
  for (const script of ["release_branch.sh", "release_dev.sh", "release_online.sh"]) {
    await copyFile(new URL("../../" + script, import.meta.url), join(repo, script));
  }
  await git(repo, "add", ".");
  await git(repo, "commit", "-qm", "Fixture main");
  await git(repo, "remote", "add", "origin", origin);
  await git(repo, "remote", "add", "gitee", gitee);
  await git(repo, "push", "origin", "main");
  await git(repo, "push", "gitee", "main");
  await git(repo, "push", "gitee", "main:release-dev", "main:release-online");
  await git(root, "clone", origin, candidate);
  const base = await git(candidate, "rev-parse", "HEAD");
  await mkdir(join(candidate, "src/app"), { recursive: true });
  await writeFile(join(candidate, "src/app/fix.ts"), "export const fixture = true;\n");
  await git(candidate, "add", ".");
  await git(candidate, "commit", "-qm", "Fixture fix");
  const sha = await git(candidate, "rev-parse", "HEAD");

  let version, runningSha;
  const server = createServer((req, res) => {
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ data: req.url === "/api/health" ? { status: "ok", version } : { config: {} } }));
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const url = "http://127.0.0.1:" + server.address().port;
  const release = new ReleaseAdapter({ checkout: repo, candidateRepository: candidate,
    verifyCommand: "/usr/bin/true", deployedRevisionCommand: "/usr/bin/true", devOrigin: url, onlineOrigin: url });
  const actualRun = release.run.bind(release);
  release.run = (command, args, options) => command === release.deployedRevisionCommand && args.length === 1
    ? Promise.resolve(runningSha) : actualRun(command, args, options);
  assert.deepEqual(await release.inspect(sha), { parents: [base], paths: ["src/app/fix.ts"] });
  await release.test(sha);
  await release.landMain(sha, base);
  const dev = await release.publish("dev", sha);
  version = dev.version;
  runningSha = dev.releaseHead;
  await release.verify("dev", dev, sha);
  const online = await release.publish("online", sha);
  version = online.version;
  runningSha = online.releaseHead;
  await release.verify("online", online, sha);
  assert.notEqual(dev.releaseHead, online.releaseHead);
  assert.equal(await release.main(), sha);
  await assert.rejects(release.publish("online", base), /Main changed/);
});
