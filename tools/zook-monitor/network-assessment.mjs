import { sampleNetwork } from "./network-probes.mjs";
import { sampleOrigin } from "./origin-probe.mjs";

export const networkSignals = ["networkLocal", "networkDomestic", "networkGlobal"];
const online = "https://app.youwoai.net";

function quorum(sites) {
  const ok = sites.filter(site => site.status === "ok").length;
  const down = sites.filter(site => site.status === "down").length;
  return { ok, status: ok >= 2 ? "ok" : down >= 2 ? "down" : "unknown" };
}

export function assess(fast, controls, origin) {
  const domestic = quorum(controls.domestic);
  const global = quorum(controls.global);
  const slow = group => controls.downloads?.[group]?.status === "down";
  const sharedSlow = slow("domestic") && slow("global");
  // One unavailable static host alone cannot discredit a public service failure.
  const regionalSlow = group => slow(group) && controls[group].some(site => site.status === "down");
  if (sharedSlow || regionalSlow("domestic")) domestic.status = "down";
  if (sharedSlow || regionalSlow("global")) global.status = "down";
  const bothDown = domestic.status === "down" && global.status === "down";
  const anyDown = domestic.status === "down" || global.status === "down";
  const healthy = domestic.status === "ok" && global.status === "ok";
  const failed = [fast.process, fast.appConfig].filter(check => check.status === "down");
  let service = "ok";
  let reason = "public_ok";
  if (failed.length) {
    service = "down";
    if (origin.status === "down") {
      reason = "origin_failure";
    } else if (failed.some(check => check.httpStatus >= 400 || check.reason === "invalid_response")) {
      reason = "public_response_error";
    } else if (anyDown) {
      service = "unknown";
      reason = sharedSlow ? "shared_transfer_failure" : bothDown ? "local_connectivity" : "regional_connectivity";
    } else {
      reason = origin.status === "ok" ? "public_path_failure" :
        healthy ? "isolated_zook_failure" : "insufficient_evidence";
    }
  }
  const signals = {
    service,
    networkLocal: bothDown ? "down" : [domestic, global].some(group => group.status === "ok") ? "ok" : "unknown",
    networkDomestic: bothDown ? "unknown" : domestic.status,
    networkGlobal: bothDown ? "unknown" : global.status,
  };
  return {
    signals, reason, domesticOk: domestic.ok, globalOk: global.ok,
    emergencyAllowed: service === "down" && healthy && origin.status === "down",
  };
}

export class NetworkAssessment {
  constructor({ network = sampleNetwork, originProbe = sampleOrigin } = {}) {
    this.network = network;
    this.originProbe = originProbe;
    this.history = [];
  }

  async measure(fast, origin, now, deadlineMs, recovering = false) {
    const diagnostics = fast.process.status === "down" || fast.appConfig.status === "down";
    if (!diagnostics && !recovering && this.latest?.signals.service === "ok" && now >= this.latest.sampledAt &&
        now - this.latest.sampledAt < 60000) return null;

    const [network, remote] = await Promise.allSettled([
      this.network({ deadlineMs, diagnostics: diagnostics || recovering }),
      diagnostics && origin === online ? this.originProbe({ deadlineMs }) : { status: "not_checked" },
    ]);
    const controls = network.status === "fulfilled" ? network.value :
      { domestic: [], global: [], reason: "probe_error" };
    const upstream = remote.status === "fulfilled" ? remote.value : { status: "unknown" };
    const result = assess(fast, controls, upstream);
    this.latest = { sampledAt: now, ...result, ...controls, origin: upstream,
      process: fast.process, appConfig: fast.appConfig, sqlStatus: fast.sql.status };
    this.history = this.history.filter(sample => sample.sampledAt > now - 1800000);
    this.history.push(this.latest);
    return this.latest;
  }
}
