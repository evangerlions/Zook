import { sampleFast, sampleBusiness, calculateSignals } from "./probes.mjs";

export const defaults = Object.freeze({
  intervalMs: 15_000, businessIntervalMs: 60_000, deadlineMs: 3_000, strikes: 3,
  llmMinCalls: 30, llmErrorFraction: 0.1,
  sqlBlockedSessions: 3, sqlIdleTransactionMs: 30_000, codexCooldownMs: 10 * 60_000,
});

const signalInputs = {
  service: ["process", "appConfig", "sql"],
  sql: ["sql"],
  llm: ["llm"],
  moderation: ["llm"],
  compaction: ["llm"],
  opsAccess: ["sql"],
};

export class Monitor {
  constructor({ origin, cli, incidents, policy = defaults, now = Date.now, log, fast = sampleFast, business = sampleBusiness }) {
    Object.assign(this, { origin, cli, incidents, policy, now, log, fast, business });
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
    const business = updateBusiness ? await this.business(this.cli) : null;
    this.recordSamples(fast, fastSampledAt);
    if (updateBusiness) {
      this.lastBusiness = now;
      this.recordSamples(business, this.now());
    }
    const signals = calculateSignals(this.latest, this.policy);
    this.signals = signals;
    for (const [signal, status] of Object.entries(signals)) {
      if (!updateBusiness && ["llm", "moderation", "compaction"].includes(signal)) continue;
      const previous = this.streaks.get(signal);
      const count = previous?.status === status ? previous.count + 1 : 1;
      this.streaks.set(signal, { status, count });
      if (signal === "sql" && status === "down" && signals.service === "down" && !this.incidents.active(signal)) continue;
      const sample = Object.fromEntries(signalInputs[signal].map(key => [key, this.latest[key]]).filter(([, value]) => value));
      await this.updateIncident(signal, status, count, sample, now);
    }
    this.sampledAt = now;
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
