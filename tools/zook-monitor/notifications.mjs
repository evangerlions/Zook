import { join } from "node:path";
import { deliveryChannels, getJson } from "./incidents.mjs";

const causeLabels = Object.freeze(Object.assign(Object.create(null), {
  database_lock: "Database session blocking confirmed.",
  database_pool: "Application database connection pool unavailable.",
  network: "Network connectivity issue.",
  upstream: "LLM upstream failure or timeout.",
  feedback_backlog: "Feedback response backlog.",
  unknown: "Root cause still needs evidence.",
}));
const actionLabels = Object.freeze(Object.assign(Object.create(null), {
  escalated: "Escalated for manual action.",
  observed_recovery: "Verified recovery from the monitor.",
  candidate_prepared: "Prepared a tested emergency patch for the publisher.",
  diagnostics_recorded: "Recorded diagnostic evidence for follow-up.",
}));

export function larkTransport(webhook, transport = fetch) {
  const url = new URL(webhook);
  if (url.protocol !== "https:" || !["open.feishu.cn", "open.larksuite.com"].includes(url.hostname)
      || url.username || url.password || !url.pathname.startsWith("/open-apis/bot/v2/hook/")) {
    throw new Error("Invalid Lark or Feishu bot webhook.");
  }
  return async ({ text }) => {
    const response = await transport(url, { method: "POST", redirect: "error",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ msg_type: "text", content: { text } }), signal: AbortSignal.timeout(8_000) });
    const result = await response.json();
    if (!response.ok || (result.code ?? result.StatusCode) !== 0) throw new Error("Lark rejected the alert.");
  };
}

export function smtpOptions(value) {
  const server = new URL(value);
  if (!["smtp:", "smtps:"].includes(server.protocol) || !server.hostname || server.search || server.hash
      || (server.pathname && server.pathname !== "/")) throw new Error("Invalid SMTP URL.");
  const secure = server.protocol === "smtps:";
  const host = server.hostname;
  const port = server.port ? Number(server.port) : secure ? 465 : 587;
  const auth = server.username ? { user: decodeURIComponent(server.username), pass: decodeURIComponent(server.password) } : undefined;
  return { host, port, secure, auth, requireTLS: !secure, connectionTimeout: 8_000, greetingTimeout: 8_000, socketTimeout: 8_000 };
}

export function emailTransport(from, to, mailer) {
  if (!from || !to) throw new Error("Set an alert email sender and recipient.");
  return async ({ subject, text, key }) => {
    await mailer.sendMail({ from, to, subject, text, messageId: `<${key.replace(/[^a-z0-9.-]/gi, "-")}@zook-monitor.local>` });
  };
}

export class Notifications {
  constructor({ incidents, transports, log, now = Date.now }) {
    Object.assign(this, { incidents, transports, log, now });
  }

  async drain() {
    for (const incident of this.incidents.records.values()) {
      const phases = ["opened", ...(incident.state === "resolved" ? ["resolved"] : []),
        ...(["complete", "needs_action"].includes(incident.investigation) ? ["investigated"] : [])];
      const release = await getJson(join(this.incidents.stateRoot, incident.id, "emergency-attempt", "status.json"), null);
      if (["verified", "stopped", "needs_action"].includes(release?.stage)) phases.push("emergency");

      for (const phase of phases) {
        await Promise.allSettled(deliveryChannels(incident).map(channel => this.send(incident, phase, channel, release)));
      }
    }
  }

  async send(incident, phase, channel, release) {
    if (!this.transports[channel]) return;
    const key = `${phase}:${channel}`, previous = incident.deliveries[key];
    const now = this.now();
    if (previous?.done || previous?.nextAt > now || previous?.attempts >= 8) return;
    const attempts = (previous?.attempts ?? 0) + 1;
    incident.deliveries[key] = { attempts, nextAt: now + Math.min(3600_000, 15_000 * 2 ** attempts) };
    await this.incidents.save(incident);
    try {
      const subject = `[Zook ${incident.severity}] ${incident.signal} ${phase}`;
      const when = phase === "opened" ? incident.openedAt : phase === "resolved" ? incident.resolvedAt : now;
      const lines = [subject, `Incident: ${incident.id}`, `Time: ${new Date(when).toISOString()}`];
      if (phase === "investigated") {
        lines.push(`Codex: ${incident.investigation}. See result.md on macm.`);
        const summary = await getJson(join(incident.directory, "summary.json"), null).catch(() => null);
        const cause = causeLabels[summary?.cause];
        if (typeof cause === "string") lines.push(`Finding: ${cause}`);
        const action = actionLabels[summary?.action];
        if (typeof action === "string") lines.push(`Action: ${action}`);
      }
      if (phase === "resolved") lines.push("The monitored checks recovered.");
      if (phase === "emergency") lines.push(`Emergency release: ${release.stage.replaceAll("_", " ")}.`);
      await this.transports[channel]({ subject, text: lines.join("\n"), key: `${incident.id}-${phase}-${channel}` });
      incident.deliveries[key] = { attempts, done: true, deliveredAt: now };
      await this.incidents.save(incident);
      this.log("notification_delivered", { id: incident.id, phase, channel });
    } catch {
      this.log("notification_failed", { id: incident.id, phase, channel, attempts });
    }
  }
}
