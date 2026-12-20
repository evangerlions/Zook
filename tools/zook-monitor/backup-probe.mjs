import { readFile } from "node:fs/promises";

export async function backupProbe(path, now) {
  try {
    const state = JSON.parse(await readFile(path, "utf8"));
    const physical = ["trial", "active"].includes(state.schedule);
    const waiting = state.schedule === "trial" && !state.lastBase && Number.isSafeInteger(state.waitingSince)
      && now >= state.waitingSince * 1000 && now - state.waitingSince * 1000 < 26 * 3600_000;
    const incremental = physical && !waiting;
    const last = incremental ? state.lastPhysical : state.lastSuccess;
    const age = now - last * 1000;
    // A normal throttled export can take 35 min after an hourly start.
    const inProgress = state.running === true && Number.isSafeInteger(state.attempt)
      && state.attempt * 1000 <= now && now - state.attempt * 1000 < 45 * 60_000;
    const pulling = state.pulling && now - state.pullStarted * 1000 < 45 * 60_000;
    const limit = incremental ? (pulling || inProgress ? 160 : 105)
      : state.schedule === "daily" || waiting ? 26 * 60 : (inProgress ? 110 : 90);
    const walWarning = physical && Boolean(state.walWarning || state.historyWarning || state.pullError || state.filesIncomplete);
    const oldBase = incremental && (!Number.isSafeInteger(state.lastBase)
      || now - state.lastBase * 1000 > 27 * 3600_000);
    const oldLogical = physical && (!Number.isSafeInteger(state.lastSuccess)
      || now - state.lastSuccess * 1000 > (state.schedule === "active" ? 171 : 27) * 3600_000);
    const fresh = Number.isSafeInteger(last) && age >= 0
      && age <= limit * 60_000;
    return {
      walWarning, oldBase, oldLogical,
      status: fresh && !walWarning && !oldBase && !oldLogical && !state.error && !state.lowSpace ? "ok" : "down",
      lastSuccess: fresh ? last : null,
      failed: Boolean(state.error), lowSpace: Boolean(state.lowSpace),
      stale: !fresh,
    };
  } catch {
    return { status: "down", unavailable: true };
  }
}
