import { networkSignals } from "./network-assessment.mjs";
import { backupProbe } from "./backup-probe.mjs";
import { sampleFast, sampleBusiness, calculateSignals, probePublic, publicPaths } from "./probes.mjs";

export const defaults = Object.freeze({
  intervalMs: 15_000, businessIntervalMs: 60_000, deadlineMs: 3_000, strikes: 3, configTimeoutStrikes: 12,
  llmMinCalls: 30, llmErrorFraction: 0.1,
  sqlBlockedSessions: 3, sqlIdleTransactionMs: 30_000, codexCooldownMs: 10 * 60_000,
});

const signalInputs = {
  backup: ["backup"],
  service: ["process", "appConfig", "sql", "network"],
  ...Object.fromEntries(networkSignals.map(key => [key, ["process", "appConfig", "network"]])),
  sql: ["sql"],
  llm: ["llm"],
  moderation: ["llm"],
  compaction: ["llm"],
  opsAccess: ["sql"],
};

export class Monitor {
  constructor({ network = null, backupPath, origin, cli, incidents, policy = defaults, now = Date.now, log, fast = sampleFast, business = sampleBusiness }) {
    Object.assign(this, { backupPath, origin, cli, incidents, policy, now, log, fast, business });
    this.network = network;
    this.latest = {};
    this.checkSampledAt = {};
    this.streaks = new Map();
    this.lastBusiness = null;
  }

  async tick() {
    const now = this.now();
    const fast = await this.fast(this.origin, this.cli, { deadlineMs: this.policy.deadlineMs });
    const fastSampledAt = this.now();
    const updateBusiness = this.lastBusiness === null || now - this.lastBusiness >= this.policy.businessIntervalMs;
    const recovering = networkSignals.some(key => this.incidents.active(key));
    const [network, business] = await Promise.all([
      this.network?.measure(fast, this.origin, now, this.policy.deadlineMs, recovering),
      updateBusiness ? this.business(this.cli) : null,
    ]);
    this.recordSamples(fast, fastSampledAt);
    if (updateBusiness) {
      this.lastBusiness = now;
      this.recordSamples(business, this.now());
    }
    const signals = calculateSignals(this.latest, this.policy);
    if (network) {
      const { networkLocal, networkDomestic, networkGlobal } = network.signals;
      const groups = [networkLocal, networkDomestic, networkGlobal];
      const status = groups.includes("down") ? "down" : groups.includes("unknown") ? "unknown" : "ok";
      this.recordSamples({ network: { status, reason: network.reason, data: network } }, now);
      signals.service = network.signals.service;
    }
    if (this.network) {
      for (const key of networkSignals) signals[key] = this.network.latest.signals[key];
    }
    if (this.backupPath) {
      const backup = await backupProbe(this.backupPath, now);
      this.recordSamples({ backup }, now);
      signals.backup = backup.status;
    }
    const isolated = signals.service === "down" && fast.process.status === "ok"
      && fast.sql.status === "ok" && fast.appConfig.reason === "timeout"
      && (fast.appConfig.httpStatus === undefined || fast.appConfig.httpStatus === 200)
      && network?.reason === "public_path_failure" && network.origin?.status === "ok";
    this.signals = signals;
    for (const [signal, status] of Object.entries(signals)) {
      if (!network && networkSignals.includes(signal)) continue;
      if (!updateBusiness && ["llm", "moderation", "compaction"].includes(signal)) continue;
      const previous = this.streaks.get(signal);
      const count = previous?.status === status ? previous.count + 1 : 1;
      this.streaks.set(signal, { status, count });
      if (signal === "service" && isolated && !this.incidents.active(signal)
          && count < (this.policy.configTimeoutStrikes ?? defaults.configTimeoutStrikes)) {
        if (count === this.policy.strikes) this.log("config_timeout_pending", { count, ...fast.appConfig });
        continue;
      }
      if (signal === "sql" && status === "down" && signals.service === "down" && !this.incidents.active(signal)) continue;
      const sample = Object.fromEntries(signalInputs[signal].map(key => [key, this.latest[key]]).filter(([, value]) => value));
      await this.updateIncident(signal, status, count, sample, now);
    }
    this.sampledAt = now;
    // Observe compatibility traffic separately, without delaying or triggering incident handling.
    if (this.fast === sampleFast && fast.appConfig.status === "ok" &&
        (this.lastLegacy == null || now - this.lastLegacy >= 300_000)) {
      this.lastLegacy = now;
      void probePublic(this.origin, publicPaths.appConfig, { legacy: true, deadlineMs: 10_000 })
        .then(reading => {
          this.recordSamples({ legacyConfig: reading }, this.now());
          this.log("legacy_config_sample", reading);
        }).catch(() => this.log("legacy_config_error"));
    }
  }

  recordSamples(readings, sampledAt) {
    for (const [key, reading] of Object.entries(readings)) {
      if (key === "feedback" && reading.data) {
        // Feedback identifiers belong to triage, not the dashboard snapshot.
        const { pendingReplies, oldestPendingAt } = reading.data;
        this.latest[key] = { ...reading, data: { pendingReplies, oldestPendingAt } };
        this.feedbackSample = reading.data;
      } else {
        if (key === "feedback") this.feedbackSample = undefined;
        this.latest[key] = reading;
      }
      if (reading.status === "not configured") delete this.checkSampledAt[key];
      else this.checkSampledAt[key] = sampledAt;
    }
  }

  async updateIncident(signal, status, count, sample, now) {
    const active = this.incidents.active(signal);
    if (status === "down" && count >= this.policy.strikes && !active) {
      const incident = await this.incidents.open(signal, sample, now);
      this.log("incident_opened", { id: incident.id, severity: incident.severity });
    } else if (status === "down" && active) {
      await this.incidents.addContext(active, sample, now);
    } else if (status === "ok" && count >= this.policy.strikes && active) {
      await this.incidents.resolve(active, sample, now);
      this.log("incident_resolved", { id: active.id });
    }
  }

  snapshot() {
    const stale = this.sampledAt !== undefined && this.now() - this.sampledAt >= this.policy.intervalMs * 3;
    return { origin: this.origin, sampledAt: this.sampledAt ?? null, stale, policy: this.policy,
      checks: this.latest, checkSampledAt: this.checkSampledAt, signals: this.signals ?? {}, incidents: this.incidents.latest() };
  }
}
