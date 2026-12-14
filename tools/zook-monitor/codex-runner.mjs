import { spawn } from "node:child_process";
import { access, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { atomicJson, getJson } from "./incidents.mjs";

export function runCodex(executable, { cwd, sessionId, prompt, onSession, readOnly = false, timeoutMs = 12 * 60_000 }) {
  const bridge = fileURLToPath(new URL("./investigation-cli.mjs", import.meta.url));
  const bridgeArgs = readOnly ? [bridge, "--read-only"] : [bridge];
  const args = ["exec", "--sandbox", "workspace-write",
    "-c", `mcp_servers.zook_cli.command=${JSON.stringify(process.execPath)}`,
    "-c", `mcp_servers.zook_cli.args=${JSON.stringify(bridgeArgs)}`];
  if (sessionId) args.push("resume");
  args.push("--json", "--skip-git-repo-check");
  if (sessionId) args.push(sessionId);
  args.push(prompt);
  const env = Object.fromEntries(["HOME", "PATH", "USER", "LOGNAME", "TMPDIR", "LANG"].map(key => [key, process.env[key]]));
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, { cwd, env, stdio: ["ignore", "pipe", "ignore"], detached: true });
    let pending = "";
    const deadline = setTimeout(() => {
      try { process.kill(-child.pid, "SIGKILL"); } catch {}
    }, timeoutMs);
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", chunk => {
      pending += chunk;
      let end;
      while ((end = pending.indexOf("\n")) !== -1) {
        const line = pending.slice(0, end);
        pending = pending.slice(end + 1);
        try {
          const event = JSON.parse(line);
          if (event.type === "thread.started" && /^[0-9a-f-]{36}$/.test(event.thread_id)) onSession(event.thread_id);
        } catch {}
      }
      if (pending.length > 1_000_000) pending = "";
    });
    child.on("error", error => { clearTimeout(deadline); reject(error); });
    child.on("close", code => { clearTimeout(deadline); resolve(code === 0); });
  });
}

export class CodexRunner {
  constructor({ incidents, cwd, privateState, executable, cooldownMs, log, now = Date.now, launch = runCodex }) {
    Object.assign(this, { incidents, cwd, executable, cooldownMs, log, now, launch });
    this.statePath = join(privateState, "codex-state.json");
  }

  async drain() {
    if (this.running || !this.executable) return;
    this.running = true;
    try { await this.runPending(); }
    finally { this.running = false; }
  }

  async investigateFeedback(item) {
    const template = await readFile(new URL("./feedback-prompt.txt", import.meta.url), "utf8");
    item.investigation = "running";
    await this.incidents.save(item);
    this.log("feedback_started", { id: item.id });
    let sessionWrite;
    const success = await this.launch(this.executable, {
      cwd: item.directory, readOnly: true,
      prompt: template.replaceAll("{反馈ID}", item.feedbackId),
      onSession: id => {
        item.sessionId = id;
        sessionWrite = this.incidents.save(item);
      },
    }).catch(() => false);
    await sessionWrite;
    if (!await this.recordResult(item)) {
      item.investigation = "needs_action";
      await this.incidents.save(item);
    }
    this.log("feedback_finished", { id: item.id, success, investigation: item.investigation });
  }

  async runPending() {
    const state = await getJson(this.statePath, {});
    const now = this.now();
    const pending = [...this.incidents.records.values()].filter(item => ["pending", "running"].includes(item.investigation));
    const queue = [];
    let feedback;
    for (const item of pending) {
      if (await this.recordResult(item)) continue;
      if (item.investigation === "running") {
        item.investigation = "needs_action";
        await this.incidents.save(item);
      } else if (item.feedbackId) {
        if (!feedback || item.openedAt < feedback.openedAt) feedback = item;
      } else queue.push(item);
    }
    if (!queue.length || (state.startedAt !== undefined && now - state.startedAt < this.cooldownMs)) {
      if (feedback) await this.investigateFeedback(feedback);
      return;
    }
    state.startedAt = now;
    await atomicJson(this.statePath, state);
    for (const item of queue) {
      item.investigation = "running";
      await this.incidents.save(item);
    }
    const prompt = await readFile(new URL("./investigation-prompt.txt", import.meta.url), "utf8");
    this.log("codex_started", { incidents: queue.length, resumed: Boolean(state.sessionId) });
    let sessionWrite = Promise.resolve();
    const success = await this.launch(this.executable, { cwd: this.cwd, prompt, sessionId: state.sessionId,
      onSession: id => {
        state.sessionId = id;
        sessionWrite = sessionWrite.then(() => atomicJson(this.statePath, state));
      },
    }).catch(() => false);
    await sessionWrite;
    for (const item of queue) {
      if (await this.recordResult(item)) continue;
      if (item.investigation !== "running") continue;
      item.investigation = "needs_action";
      await this.incidents.save(item);
    }
    this.log("codex_finished", { success });
  }

  async recordResult(item) {
    if (!["pending", "running"].includes(item.investigation)) return false;
    const path = join(item.directory, "result.md");
    const available = await access(path).then(() => true, () => false);
    if (!available) return false;
    item.investigation = "complete";
    if (item.feedbackId) {
      item.state = "resolved";
      item.resolvedAt = this.now();
    }
    await this.incidents.save(item);
    return true;
  }
}
