import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { probePublic, publicPaths } from "./probes.mjs";

const execute = promisify(execFile);

export class ReleaseAdapter {
  constructor({ checkout, candidateRepository, verifyCommand, deployedRevisionCommand, devOrigin, onlineOrigin }) {
    if (![checkout, candidateRepository, verifyCommand, deployedRevisionCommand].every(path => typeof path === "string" && path.startsWith("/"))) {
      throw new Error("Emergency releases require absolute paths for the publisher, candidate checkout, verifier, and deployed revision command.");
    }
    Object.assign(this, { checkout, candidateRepository, verifyCommand, deployedRevisionCommand, devOrigin, onlineOrigin });
  }

  async run(command, args, { extraEnv, timeout = 60_000, isolated = false } = {}) {
    const { stdout } = await execute(command, args, {
      cwd: this.checkout, env: isolated ? { PATH: "/usr/bin:/bin:/opt/homebrew/bin:/usr/local/bin", LC_ALL: "C" }
        : { ...process.env, LC_ALL: "C", ...extraEnv }, timeout, maxBuffer: 1024 * 1024,
    });
    return stdout.trim();
  }

  git(...args) { return this.run("git", args); }

  async main() {
    return (await this.git("ls-remote", "--exit-code", "origin", "refs/heads/main")).split("\t")[0];
  }

  async inspect(sha) {
    if (await this.git("status", "--porcelain", "--untracked-files=all")) throw new Error("Publisher checkout is dirty.");
    const remote = await this.main();
    await this.git("fetch", "origin", remote);
    await this.git("fetch", "--no-tags", "--", this.candidateRepository, sha);
    const parents = (await this.git("show", "-s", "--format=%P", sha)).split(" ");
    const paths = (await this.git("diff", "--name-only", "--no-renames", "-z", parents[0], sha)).split("\x00").filter(Boolean);
    // Symlinks and submodules are outside the emergency patch contract.
    const raw = await this.git("diff", "--raw", "--no-renames", parents[0], sha);
    if (/^:\d{6} (?:120000|160000) /m.test(raw)) throw new Error("Unexpected candidate file mode.");
    return { parents, paths };
  }

  async test(sha) {
    // The configured verifier runs the candidate in its own test sandbox.
    await this.run(this.verifyCommand, [sha, this.checkout], { timeout: 8 * 60_000, isolated: true });
  }

  async landMain(sha, base) {
    if (await this.main() !== base) throw new Error("Main changed before release.");
    await this.git("merge-base", "--is-ancestor", base, sha);
    await this.git("push", `--force-with-lease=refs/heads/main:${base}`, "origin", `${sha}:refs/heads/main`);
  }

  async publish(slot, sha) {
    if (await this.main() !== sha) throw new Error("Main changed before release.");
    await this.git("fetch", "origin", "main");
    await this.git("checkout", "--detach", sha);
    if (await this.git("status", "--porcelain", "--untracked-files=all")) throw new Error("Publisher checkout is dirty.");
    const script = slot === "dev" ? "release_dev.sh" : "release_online.sh";
    const output = await this.run("bash", [resolve(this.checkout, script)], {
      extraEnv: { ZOOK_RELEASE_SOURCE_SHA: sha, REMOTE: "origin" }, timeout: 3 * 60_000,
    });
    const releaseHead = /release_head:\s*([a-f0-9]{40})/.exec(output)?.[1];
    const version = /app_version:\s*(\S+)/.exec(output)?.[1];
    if (!releaseHead || !version) throw new Error("Release script did not emit its receipt.");
    return { releaseHead, version };
  }

  async verify(slot, receipt, sha) {
    await this.git("merge-base", "--is-ancestor", sha, receipt.releaseHead);
    const name = `refs/heads/release-${slot}`;
    const assertReleaseHead = async () => {
      const refs = await Promise.all(["origin", "gitee"].map(remote => this.git("ls-remote", "--exit-code", remote, name)));
      if (!refs.every(ref => ref.split("\t")[0] === receipt.releaseHead)) throw new Error("Release branch moved.");
    };
    await assertReleaseHead();
    const origin = slot === "dev" ? this.devOrigin : this.onlineOrigin;
    for (let i = 0; i < 80; i++) {
      const [version, config] = await Promise.all([
        this.runtimeVersion(origin), probePublic(origin, publicPaths.appConfig),
      ]);
      if (version === receipt.version && config.status === "ok") {
        const running = await this.run(this.deployedRevisionCommand, [slot], { timeout: 10_000 }).catch(() => null);
        if (running === receipt.releaseHead) {
          await assertReleaseHead();
          return;
        }
      }
      await sleep(15_000);
    }
    throw new Error("Exact release did not become healthy.");
  }

  async runtimeVersion(origin) {
    try {
      const response = await fetch(new URL(publicPaths.process, origin), {
        headers: { "cache-control": "no-cache" }, signal: AbortSignal.timeout(3_000), redirect: "error",
      });
      const { data } = await response.json();
      return response.ok && data?.status === "ok" ? data.version : null;
    } catch { return null; }
  }
}
