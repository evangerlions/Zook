import { chmod, mkdir, readFile, readdir, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";

export async function atomicJson(path, value) {
  const temporary = path + "." + randomUUID() + ".tmp";
  await writeFile(temporary, JSON.stringify(value, null, 2) + "\n", { mode: 0o600 });
  await rename(temporary, path);
}

export async function getJson(path, fallback) {
  try { return JSON.parse(await readFile(path, "utf8")); }
  catch (error) { if (error.code === "ENOENT") return fallback; throw error; }
}

const shanghai = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit",
});
const critical = new Set(["service"]);
const knownSignals = new Set(["networkLocal", "networkDomestic", "networkGlobal", "backup", "service", "sql", "llm", "moderation", "compaction", "feedback", "opsAccess"]);
export function deliveryChannels(incident, primary = "leo") {
  return incident.severity === "critical" || incident.signal === "backup" ? [primary, "email"] : [primary];
}

export class Incidents {
  constructor(root, stateRoot = join(root, '..', 'incident-state'), { queueInvestigations = false } = {}) {
    this.queueInvestigations = queueInvestigations;
    this.root = root;
    this.stateRoot = stateRoot;
    this.records = new Map();
    this.latestSamples = new WeakMap();
    this.pendingWrites = new Map();
  }

  async load() {
    await mkdir(this.root, { recursive: true, mode: 0o700 });
    await chmod(this.root, 0o700);
    await mkdir(this.stateRoot, { recursive: true, mode: 0o700 });
    for (const year of await readdir(this.stateRoot, { withFileTypes: true })) {
      if (!year.isDirectory() || !/^\d{4}$/.test(year.name)) continue;
      const parent = join(this.stateRoot, year.name);
      for (const entry of await readdir(parent, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const id = join(year.name, entry.name);
        const status = await getJson(join(parent, entry.name, "status.json"), null);
        if (status?.id === id && knownSignals.has(status.signal)) {
          // Legacy backlog alerts have no individual submission to investigate.
          if (status.signal === "feedback" && !status.feedbackId) continue;
          this.records.set(id, { ...status, directory: this.directoryFor(id, status.feedbackId) });
        }
      }
    }
  }

  directoryFor(id, feedbackId) {
    return feedbackId ? join(this.root, "..", "feedback", id) : join(this.root, id);
  }

  active(signal) {
    return [...this.records.values()].find(item => item.signal === signal && item.state === "open");
  }

  async save(incident, resolution) {
    const previous = this.pendingWrites.get(incident.id);
    const save = (previous ?? Promise.resolve()).catch(() => {}).then(() => {
      const { directory, ...status } = incident;
      // Decide under the existing write queue so concurrent acknowledgments cannot overwrite the first.
      if (resolution && status.state === "open") Object.assign(status, resolution);
      const authoritative = join(this.stateRoot, incident.id);
      return mkdir(authoritative, { recursive: true, mode: 0o700 }).then(async () => {
        await atomicJson(join(authoritative, "status.json"), status);
        if (resolution) {
          incident.state = status.state;
          incident.resolvedAt = status.resolvedAt;
          incident.resolvedBy = status.resolvedBy;
        }
        const { signal, severity, state, investigation, openedAt, resolvedAt, resolvedBy } = status;
        await atomicJson(join(directory, "status.json"), { signal, severity, state, investigation, openedAt, resolvedAt, resolvedBy });
      });
    });
    this.pendingWrites.set(incident.id, save);
    try { await save; } finally {
      if (this.pendingWrites.get(incident.id) === save) this.pendingWrites.delete(incident.id);
    }
  }

  async open(signal, sample, now, feedbackId, feedbackMessageAt) {
    const date = shanghai.format(now);
    const suffix = `${date.slice(5)}-${signal}-${randomUUID().slice(0, 8)}`;
    const id = `${date.slice(0, 4)}/${suffix}`;
    const directory = this.directoryFor(id, feedbackId), severity = critical.has(signal) ? "critical" : "warning";
    const incident = { id, directory, signal, severity, feedbackId, feedbackMessageAt, state: "open", openedAt: now, lastEvidenceAt: now,
      lastEvidenceKey: null, investigation: this.queueInvestigations ? "pending" : "disabled", deliveries: {} };
    await mkdir(join(directory, "context"), { recursive: true, mode: 0o700 });
    await mkdir(join(this.stateRoot, id, "context"), { recursive: true, mode: 0o700 });
    await writeFile(join(directory, "alert.md"),
      feedbackId ? `# AINovel feedback\n\nFeedback ID: ${feedbackId}\n` : `# Zook ${signal} alert\n\nSeverity: ${severity}\nOpened: ${new Date(now).toISOString()}\n\nRead the redacted measurements in context/. Write findings to result.md. Recovery is verified by the monitor.\n`,
      { mode: 0o600 });
    await this.addContext(incident, sample, now, true);
    this.records.set(id, incident);
    return incident;
  }

  async addContext(incident, sample, now, force = false) {
    const evidence = { sampledAt: new Date(now).toISOString(), checks: sample };
    this.latestSamples.set(incident, evidence);
    // Persist changes to failure mode immediately. Repeated measurements get one snapshot per five minutes.
    const key = JSON.stringify(Object.fromEntries(Object.entries(sample).map(([name, value]) =>
      [name, [value.status, value.reason, value.httpStatus]])));
    if (!force && key === incident.lastEvidenceKey && now - incident.lastEvidenceAt < 300_000) return;
    const name = `${now}-${randomUUID().slice(0, 8)}.json`;
    await atomicJson(join(this.stateRoot, incident.id, "context", name), evidence);
    await atomicJson(join(incident.directory, "context", name), evidence);
    incident.lastEvidenceAt = now;
    incident.lastEvidenceKey = key;
    await this.save(incident);
  }

  async resolveFeedback(id, by) {
    const incident = this.records.get(id);
    if (!incident) return null;
    if (incident.signal !== "feedback" || !incident.feedbackId) {
      throw Object.assign(new Error("Only feedback incidents can be resolved manually"), { code: "NOT_FEEDBACK" });
    }
    await this.save(incident, { state: "resolved", resolvedAt: Date.now(), resolvedBy: by });
    const { state, resolvedAt, resolvedBy } = incident;
    return { id, state, resolvedAt, resolvedBy };
  }

  async resolve(incident, sample, now) {
    incident.state = "resolved";
    incident.resolvedAt = now;
    await this.addContext(incident, sample, now, true);
  }

  latest(limit = 30) {
    return [...this.records.values()].sort((a, b) => Number(b.state === "open") - Number(a.state === "open") || b.openedAt - a.openedAt)
      .slice(0, limit)
      .map(({ id, signal, severity, state, investigation, openedAt, resolvedAt, resolvedBy }) =>
        ({ id, signal, severity, state, investigation, openedAt, resolvedAt, resolvedBy }));
  }

  async detail(id) {
    const item = this.records.get(id);
    if (!item) return null;
    const { signal, severity, state, investigation, openedAt, resolvedAt, resolvedBy } = item;
    const evidence = join(this.stateRoot, id, "context");
    const files = (await readdir(evidence)).filter(path => path.endsWith(".json")).sort().slice(-10);
    const context = await Promise.all(files.map(file => getJson(join(evidence, file), null)));
    return { id, signal, severity, state, investigation, openedAt, resolvedAt, resolvedBy, context };
  }
}
