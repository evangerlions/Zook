#!/usr/bin/env node
import { lstat, mkdir } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve, sep } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { FileVault } from "../zook-cli/file-vault.mjs";
import { ZookClient, serverOrigin } from "../zook-cli/client.mjs";
import { dashboard } from "./http.mjs";
import { Incidents, getJson } from "./incidents.mjs";
import { Monitor, defaults } from "./monitor.mjs";
import { Notifications, leoTransport, larkTransport, emailTransport, smtpOptions } from "./notifications.mjs";
import { FeedbackInbox } from "./feedback.mjs";
import { EmergencyPublisher } from "./emergency-publisher.mjs";
import { ReleaseAdapter } from "./release-adapter.mjs";
import { sampleFast } from "./probes.mjs";
import { NetworkAssessment } from "./network-assessment.mjs";

const log = (event, fields = {}) => console.log(JSON.stringify({ at: new Date().toISOString(), event, ...fields }));

async function main() {
  process.umask(0o077);
  const cwd = process.env.ZOOK_MONITOR_STATE ?? join(homedir(), ".zook", "ops-monitor");
  await mkdir(cwd, { recursive: true, mode: 0o700 });
  const config = await getJson(join(cwd, "config.json"), {});
  const origin = serverOrigin(config.origin ?? "https://app.youwoai.net");
  const policy = { ...defaults, ...config.policy };
  delete policy.feedbackAgeMs; // Ignore retired thresholds in existing installations.
  for (const [key, value] of Object.entries(policy)) {
    if (!(key in defaults) || !Number.isFinite(value) || value <= 0 || (key === "llmErrorFraction" && value > 1)) {
      throw new Error("Invalid monitoring policy.");
    }
  }
  const vault = config.profile && new FileVault({ origin, name: config.profile,
    directory: process.env.ZOOK_CLI_STATE ?? join(homedir(), ".zook", "cli") });
  // Restrict the unattended service to a read-only token even if a wrong profile name is configured.
  const cli = vault && new ZookClient({ origin, vault: {
    read: async () => {
      const value = await vault.read();
      if (value?.role !== "monitor") throw Object.assign(new Error("Monitoring-only profile required."), { code: "MONITOR_PROFILE_REQUIRED" });
      return value;
    },
    write: data => vault.write(data),
    exclusive: action => vault.exclusive(action),
  }, milliseconds: policy.deadlineMs });
  const investigation = join(cwd, "investigation");
  const incidents = new Incidents(join(investigation, "zookAlert"), join(cwd, "incident-state"));
  await incidents.load();
  const monitor = new Monitor({
    origin, cli, incidents, policy, log,
    network: origin === "https://app.youwoai.net" ? new NetworkAssessment() : null,
    backupPath: config.backup === true ? join(homedir(), ".zook", "backup", "status.json") : null,
  });
  const transports = {};
  const secretPath = join(cwd, "notification-secrets.json");
  const secretStat = await lstat(secretPath).catch(error => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  if (secretStat && (!secretStat.isFile() || (secretStat.mode & 0o077))) {
    throw new Error("Notification credentials must be a private regular file.");
  }
  const secrets = await getJson(secretPath, {});
  if (secrets.larkWebhook && !secrets.leoWebhook) transports.lark = larkTransport(secrets.larkWebhook);
  if (secrets.smtpUrl) {
    const { default: nodemailer } = await import("nodemailer");
    const smtp = nodemailer.createTransport(smtpOptions(secrets.smtpUrl));
    transports.email = emailTransport(config.alertFrom, config.alertTo, smtp);
  }
  if (secrets.leoWebhook) {
    transports.leo = leoTransport(secrets.leoWebhook);
  }
  // Do not replay historical recoveries when enabling the new channel.
  const legacyResolved = new Set([...incidents.records.values()]
    .filter(item => item.state === "resolved" && !Object.keys(item.deliveries).some(key => key.endsWith(":leo")))
    .map(item => item.id));
  const notifications = new Notifications({ incidents, transports, log, legacyResolved });
  // Only consume individual IDs when the read endpoint supplies them.
  const inbox = config.codex && cli && origin === "https://app.youwoai.net"
    ? new FeedbackInbox({ incidents, origin, cli, log }) : null;
  let lastFeedbackSample;
  if (config.emergency) {
    const underInvestigation = path => typeof path === "string" && resolve(path).startsWith(resolve(investigation) + sep);
    if (!underInvestigation(config.emergency.candidateRepository) ||
      ["checkout", "verifyCommand", "deployedRevisionCommand"].some(key => underInvestigation(config.emergency[key]))) {
      throw new Error("Emergency publisher, verifier, and deployment receipt must be outside the Codex work area.");
    }
  }
  const publish = config.emergency && cli ? new EmergencyPublisher({
    incidents, log, probe: async () => {
      const fast = await sampleFast(origin, cli, { deadlineMs: policy.deadlineMs });
      if (!monitor.network) return fast;
      const check = await new NetworkAssessment().measure(fast, origin, Date.now(), policy.deadlineMs);
      if (!check.emergencyAllowed) throw new Error("Independent service failure not confirmed");
      return fast;
    },
    release: new ReleaseAdapter({ ...config.emergency, onlineOrigin: origin, devOrigin: serverOrigin(config.emergency.devOrigin) }),
  }) : null;
  const readiness = () => ({ ops: Boolean(cli), lark: Boolean(transports.lark), leo: Boolean(transports.leo), email: Boolean(transports.email),
    codex: false, emergency: Boolean(publish) });
  const assets = config.assets ?? fileURLToPath(new URL("./dashboard/build/web", import.meta.url));
  const server = dashboard({ monitor, incidents, assets, readiness });
  const port = config.port ?? 18747;
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Invalid dashboard port.");
  await new Promise((resolve, reject) => server.once("error", reject).listen(port, "127.0.0.1", resolve));
  log("monitor_started", { origin, port, ...readiness() });
  const busy = new Set();
  function background(name, job) {
    if (busy.has(name)) return;
    busy.add(name);
    void job().catch(() => log("monitor_worker_error", { worker: name })).finally(() => busy.delete(name));
  }
  while (true) {
    const started = performance.now();
    await monitor.tick().catch(() => log("monitor_sample_error"));
    background("notification", () => notifications.drainStandard());
    if (transports.leo) background("leo", () => notifications.drainLeo());
    const sample = monitor.feedbackSample;
    if (inbox && sample && sample !== lastFeedbackSample) {
      background("feedback", async () => {
        await inbox.poll(sample);
        lastFeedbackSample = sample;
      });
    }
    if (publish && (!monitor.network || (monitor.network.latest?.emergencyAllowed && !monitor.snapshot().stale))) {
      background("emergency", () => publish.drain());
    }
    await sleep(Math.max(0, policy.intervalMs - (performance.now() - started)));
  }
}

await main().catch(() => { log("monitor_start_failed"); process.exitCode = 1; });
