import { join } from "node:path";
import { atomicJson, getJson } from "./incidents.mjs";
import { runInvestigationCli } from "./investigation-client.mjs";

export class FeedbackInbox {
  constructor({ incidents, origin, log, now = Date.now, query = runInvestigationCli }) {
    Object.assign(this, { incidents, origin, log, now, query });
    this.path = join(incidents.stateRoot, "feedback-start.json");
  }

  async poll() {
    let start = await getJson(this.path, null);
    if (!start) {
      start = { origin: this.origin, since: this.now() };
      await atomicJson(this.path, start);
    }
    if (start.origin !== this.origin) throw new Error("Feedback state belongs to another environment");
    const seen = new Set();
    for (const item of this.incidents.records.values()) {
      if (item.feedbackId) seen.add(item.feedbackId);
    }
    // The Admin list is ordered by activity. Expand the window after downtime or a burst.
    const since = this.lastPoll ?? start.since;
    const sampledAt = this.now();
    let items;
    for (const limit of [5, 25, 100, 500]) {
      const path = "/api/v1/admin/apps/ai_novel/feedback?limit=" + limit;
      const result = JSON.parse(await this.query({ command: "api call", method: "GET", path }));
      items = result.items;
      if (!Array.isArray(items)) throw new Error("Missing feedback list");
      if (items.length < limit || items.some(item => Date.parse(item.updatedAt) < since)) break;
      if (limit === 500) this.log("feedback_window_full");
    }
    for (const item of items.reverse()) {
      if (!/^[A-Za-z0-9_-]{1,100}$/.test(item.id ?? "") || !Number.isFinite(Date.parse(item.createdAt))) {
        throw new Error("Invalid feedback record");
      }
      if (Date.parse(item.createdAt) < start.since || seen.has(item.id)) continue;
      const incident = await this.incidents.open("feedback", {
        feedback: { status: "ok", createdAt: item.createdAt },
      }, sampledAt, item.id);
      seen.add(item.id);
      this.log("feedback_queued", { id: incident.id });
    }
    this.lastPoll = sampledAt;
    if (since === start.since) this.log("feedback_checked", { fetched: items.length });
  }
}
