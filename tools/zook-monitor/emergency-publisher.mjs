import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { atomicJson, getJson } from "./incidents.mjs";
import { databaseBlocking } from "./probes.mjs";

export const shaPattern = /^[a-f0-9]{40}$/;
const eligiblePaths = /^(src\/(?:app|modules|services|infrastructure\/database)\/|test\/(?:unit|integration)\/)/;
const excludedPaths = /(?:^|\/)(?:AGENTS\.md|migrations\/)|(?:secret|credential|password|sensitive.operation)/i;

export class EmergencyPublisher {
  constructor({ incidents, release, probe, log, delay = sleep, now = Date.now }) {
    Object.assign(this, { incidents, release, probe, log, delay, now });
  }

  async drain() {
    if (this.running) return;
    const incident = this.incidents.active("service");
    if (!incident || incident.investigation !== "complete") return;
    this.running = true;
    try {
      const plan = await getJson(join(incident.directory, "candidate.json"), null);
      if (!plan || !shaPattern.test(plan.sha)) return;
      await this.attempt(incident, plan.sha);
    } finally {
      this.running = false;
    }
  }

  async attempt(incident, sha) {
    const directory = join(this.incidents.stateRoot, incident.id, "emergency-attempt");
    try { await mkdir(directory, { mode: 0o700 }); }
    catch (error) { if (error.code === "EEXIST") return; throw error; }
    const state = { sha, startedAt: this.now(), stage: "preflight" };
    const report = async (stage, reason) => {
      Object.assign(state, { stage, ...(reason && { reason }) });
      await atomicJson(join(directory, "status.json"), state);
      this.log("emergency_release", { id: incident.id, sha, stage, reason });
    };
    await report("preflight");
    try {
      for (let index = 0; index < 3; index++) {
        if (index > 0) await this.delay(15_000);
        if (incident.state !== "open" || !databaseBlocking(await this.probe())) {
          await report("stopped", "database_block_not_confirmed");
          return;
        }
      }
      const base = await this.release.main();
      const candidate = await this.release.inspect(sha);
      if (candidate.parents.length !== 1 || candidate.parents[0] !== base
          || !candidate.paths.length || !candidate.paths.every(path => eligiblePaths.test(path) && !excludedPaths.test(path))) {
        await report("stopped", "candidate_scope_or_base_changed");
        return;
      }
      await this.release.test(sha);
      if (await this.release.main() !== base) throw new Error("main_changed");
      if (incident.state !== "open" || !databaseBlocking(await this.probe())) {
        await report("stopped", "database_block_cleared_before_main");
        return;
      }
      await report("landing_main");
      await this.release.landMain(sha, base);
      await report("publishing_dev");
      const dev = await this.release.publish("dev", sha);
      await this.release.verify("dev", dev, sha);
      if (incident.state !== "open" || !databaseBlocking(await this.probe())) {
        await report("stopped", "database_block_cleared_before_online");
        return;
      }
      if (await this.release.main() !== sha) throw new Error("main_changed");
      await report("publishing_online");
      const online = await this.release.publish("online", sha);
      await this.release.verify("online", online, sha);
      await report("verified");
    } catch {
      await report("needs_action", "a_release_step_failed");
    }
  }
}
