import { join } from "node:path";
import { atomicJson, getJson } from "./incidents.mjs";

function parseTime(value) {
  const time = typeof value === "string" ? Date.parse(value) : NaN;
  if (!Number.isFinite(time)) throw new Error("Invalid feedback timestamp");
  return time;
}

function feedbackUpdate(item) {
  if (typeof item?.id !== "string" || !/^[A-Za-z0-9_-]{1,100}$/.test(item.id) ||
      !["new", "doing", "done"].includes(item.status) || typeof item.needsReply !== "boolean") {
    throw new Error("Invalid feedback record");
  }
  const userAt = parseTime(item.lastUserMessageAt);
  const supportAt = item.lastSupportMessageAt === null ? null : parseTime(item.lastSupportMessageAt);
  parseTime(item.createdAt);
  parseTime(item.updatedAt);
  return { id: item.id, createdAt: item.createdAt, userAt, supportAt,
    handled: item.status === "done" || !item.needsReply };
}

// Older incidents only recorded the local observation time.
function messageTime(incident) {
  return incident.feedbackMessageAt ?? incident.openedAt;
}

async function collectUpdates(first, cli) {
  const cursors = new Set();
  const updates = new Map();
  let page = first;
  while (true) {
    if (!Array.isArray(page?.items)) throw new Error("Invalid feedback list");
    for (const item of page.items) {
      const update = feedbackUpdate(item);
      if (updates.has(update.id)) throw new Error("Duplicate feedback ID");
      updates.set(update.id, update);
    }
    const cursor = page.nextCursor;
    if (cursor == null) return [...updates.values()].reverse();
    if (typeof cursor !== "string" || !cursor || cursors.has(cursor)) throw new Error("Invalid feedback cursor");
    cursors.add(cursor);
    page = await cli.call("GET", "/api/v1/ops/feedback?cursor=" + encodeURIComponent(cursor));
  }
}

export class FeedbackInbox {
  constructor({ incidents, origin, cli, log, now = Date.now }) {
    Object.assign(this, { incidents, origin, cli, log, now });
    this.path = join(incidents.stateRoot, "feedback-start.json");
  }

  async poll(result) {
    if (!result) return;
    let start = await getJson(this.path, null);
    if (!start) {
      start = { origin: this.origin, since: this.now() };
      await atomicJson(this.path, start);
    }
    if (start.origin !== this.origin || !Number.isFinite(start.since)) throw new Error("Invalid feedback start");
    if (result.items === undefined) {
      if (!this.summaryOnly) this.log("feedback_summary_only");
      this.summaryOnly = true;
      return;
    }
    this.summaryOnly = false;
    const updates = await collectUpdates(result, this.cli);
    const latest = new Map();
    for (const incident of this.incidents.records.values()) {
      if (!incident.feedbackId) continue;
      const prior = latest.get(incident.feedbackId);
      if (!prior || messageTime(incident) > messageTime(prior)) latest.set(incident.feedbackId, incident);
    }
    // Absence from a page is never evidence of resolution.
    for (const item of updates) {
      await this.sync(item, latest.get(item.id), start.since);
    }
  }

  async sync(item, previous, since) {
    if (previous && item.userAt < (previous.feedbackMessageAt ?? 0)) return;
    if (previous?.state === "open") {
      // A reply and another user message can both arrive between two polls.
      const answered = item.supportAt !== null && item.supportAt > messageTime(previous) && item.supportAt < item.userAt;
      if (!item.handled && !answered) {
        if (item.userAt > messageTime(previous)) {
          previous.feedbackMessageAt = item.userAt;
          await this.incidents.save(previous);
        }
        return;
      }
      const result = await this.incidents.resolveFeedback(previous.id, "zook");
      if (result.resolvedBy === "zook") this.log("incident_resolved", { id: previous.id, resolvedBy: "zook" });
    }
    if (item.handled || item.userAt < since || (previous && item.userAt <= messageTime(previous))) return;
    const incident = await this.incidents.open("feedback", {
      feedback: { status: "ok", createdAt: item.createdAt },
    }, this.now(), item.id, item.userAt);
    this.log("feedback_queued", { id: incident.id });
  }
}
