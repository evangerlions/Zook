import { emailEvidence } from "./email-content.mjs";
import { createHmac } from "node:crypto";
import { leoPayload, leoPhase } from "./leo-notifications.mjs";
import { join } from "node:path";
import { deliveryChannels, getJson } from "./incidents.mjs";

const causeLabels = Object.freeze(Object.assign(Object.create(null), {
  database_lock: "Database session blocking confirmed.",
  database_pool: "Application database connection pool unavailable.",
  network: "Network connectivity issue.",
  upstream: "LLM upstream failure or timeout.",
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

export function leoTransport({ url, secret }, transport = fetch) {
  const target = new URL(url);
  if (!["http:", "https:"].includes(target.protocol) || target.username || target.password ||
      typeof secret !== "string" || !secret.trim()) throw new Error("Invalid Leo webhook.");
  return async payload => {
    const body = JSON.stringify(payload);
    const timestamp = String(Math.floor(Date.now() / 1000));
    const signature = createHmac("sha256", secret).update(timestamp + "." + body).digest("hex");
    const response = await transport(target, {
      method: "POST", redirect: "error", body, signal: AbortSignal.timeout(8_000),
      headers: {
        "Content-Type": "application/json",
        "X-Webhook-Timestamp": timestamp,
        "X-Webhook-Signature-V2": signature,
      },
    });
    await response.body?.cancel?.();
    if (!response.ok) throw new Error("Leo rejected the alert.");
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
  #emailInFlight = new WeakSet();

  constructor({
    incidents, transports, log, now = Date.now,
    suppressPath = join(incidents.stateRoot, "..", "suppress.json"),
    legacyResolved = new Set(),
  }) {
    Object.assign(this, { incidents, transports, log, now, suppressPath, legacyResolved });
  }

  async drain() {
    await Promise.all([this.drainStandard(), this.drainLeo()]);
  }

  async drainLeo() {
    if (!this.transports.leo) return;
    for (const incident of this.incidents.records.values()) {
      if (this.legacyResolved.has(incident.id) || !deliveryChannels(incident).includes("leo")) continue;
      try {
        const phase = await leoPhase(incident, this.incidents, this.suppressPath, this.now(), this.log);
        if (!phase) continue;
        await this.send(incident, phase, "leo");
        if (phase !== "resolved" && incident.state === "resolved" && incident.deliveries[phase + ":leo"]?.done) {
          await this.send(incident, "resolved", "leo");
        }
      } catch {
        this.log("notification_failed", { id: incident.id, channel: "leo" });
      }
    }
  }

  async drainStandard() {
    for (const incident of this.incidents.records.values()) {
      const phases = ["opened", ...(incident.state === "resolved" && !incident.feedbackId ? ["resolved"] : []),
        ...(["complete", "needs_action"].includes(incident.investigation) ? ["investigated"] : [])];
      const release = await getJson(join(this.incidents.stateRoot, incident.id, "emergency-attempt", "status.json"), null);
      if (["verified", "stopped", "needs_action"].includes(release?.stage)) phases.push("emergency");

      const channels = deliveryChannels(incident, this.transports.leo ? "leo" : "lark").filter(channel => channel !== "leo");
      for (const phase of phases) {
        await Promise.allSettled(channels.map(channel => this.send(incident, phase, channel, release)));
      }
    }
  }

  async send(incident, phase, channel, release) {
    if (channel !== "email") return this.deliver(incident, phase, channel, release);
    if (this.#emailInFlight.has(incident)) return;
    this.#emailInFlight.add(incident);
    try {
      await this.deliver(incident, phase, channel, release);
    } finally {
      this.#emailInFlight.delete(incident);
    }
  }

  async deliver(incident, phase, channel, release) {
    if (!this.transports[channel]) return;
    const openingMail = channel === "email" && phase === "opened";
    if (openingMail && incident.state === "resolved") return;
    const key = `${phase}:${channel}`, previous = incident.deliveries[key];
    const now = this.now();
    if (previous?.done || previous?.nextAt > now || previous?.attempts >= 8) return;
    const attempts = (previous?.attempts ?? 0) + 1;
    incident.deliveries[key] = { attempts, nextAt: now + Math.min(3600_000, 15_000 * 2 ** attempts) };
    await this.incidents.save(incident);
    // Resolution can race the durable reservation. Never start a stale SMTP send.
    if (openingMail && incident.state === "resolved") return;
    try {
      if (channel === "leo") {
        await this.transports.leo(await leoPayload(this.incidents, incident, phase, now));
      } else {
        await this.sendStandard(incident, phase, channel, release, now);
      }
      incident.deliveries[key] = { attempts, done: true, deliveredAt: now };
      await this.incidents.save(incident);
      this.log("notification_delivered", { id: incident.id, phase, channel });
    } catch {
      this.log("notification_failed", { id: incident.id, phase, channel, attempts });
    }
  }

  async sendStandard(incident, phase, channel, release, now) {
    const subject = `[Zook ${incident.severity}] ${incident.signal} ${phase}`;
    const when = phase === "opened" ? incident.openedAt : phase === "resolved" ? incident.resolvedAt : now;
    const lines = [subject, `Incident: ${incident.id}`, `Time: ${new Date(when).toISOString()}`];
    if (channel === "email") {
      lines.unshift(...await emailEvidence(this.incidents, incident, phase, now));
      if (phase === "opened" && incident.state === "resolved") return;
    }
    if (phase === "investigated") {
      lines.push(`Codex: ${incident.investigation}. See result.md on macm.`);
      const summary = await getJson(join(incident.directory, "summary.json"), null).catch(() => null);
      const cause = causeLabels[summary?.cause];
      if (typeof cause === "string") lines.push(`Finding: ${cause}`);
      const action = actionLabels[summary?.action];
      if (typeof action === "string") lines.push(`Action: ${action}`);
    }
    if (phase === "resolved") {
      if (channel === "email" && !incident.deliveries["opened:email"]?.done) {
        lines.push(`Opened: ${new Date(incident.openedAt).toISOString()}`,
          `Resolved: ${new Date(incident.resolvedAt).toISOString()}`,
          "No opening email was confirmed before recovery.");
      }
      lines.push("The monitored checks recovered.");
    }
    if (phase === "emergency") lines.push(`Emergency release: ${release.stage.replaceAll("_", " ")}.`);
    await this.transports[channel]({ subject, text: lines.join("\n"), key: `${incident.id}-${phase}-${channel}` });
  }
}
