import { getJson } from "./incidents.mjs";

function timestamp(value) {
  if (typeof value === "string") return Date.parse(value);
  return Number.isFinite(value) ? value : NaN;
}

async function matchingRule(path, signal, now, log) {
  try {
    const data = await getJson(path, []);
    const rules = Array.isArray(data) ? data : data?.rules;
    if (!Array.isArray(rules)) throw new Error("Invalid rule list");
    return rules.find(rule =>
      rule?.signal === signal && rule.severity === "warning" &&
      typeof rule.id === "string" && rule.id.trim() &&
      timestamp(rule.createdAt) <= now && now < timestamp(rule.expiresAt) &&
      Number.isSafeInteger(rule.maxDurationMs) && rule.maxDurationMs >= 0 &&
      Number.isSafeInteger(rule.maxOccurrencesPerHour) && rule.maxOccurrencesPerHour >= 0);
  } catch {
    log("suppress_rules_invalid", { signal });
    return undefined;
  }
}

function exceedsLimit(records, incident, rule, end) {
  if (end - incident.openedAt > rule.maxDurationMs) return true;
  // Check every rolling window ending during this incident, including its opening.
  const times = [];
  for (const item of records.values()) {
    if (item.signal === incident.signal && item.openedAt > incident.openedAt - 3_600_000 &&
        item.openedAt <= end) times.push(item.openedAt);
  }
  times.sort((a, b) => a - b);
  let start = 0;
  for (const [index, time] of times.entries()) {
    while (times[start] <= time - 3_600_000) start++;
    if (time >= incident.openedAt && index - start + 1 > rule.maxOccurrencesPerHour) return true;
  }
  return false;
}

export async function leoPhase(incident, incidents, path, now, log) {
  const deliveries = incident.deliveries;
  if (deliveries["suppressed:leo"] || deliveries["resolved:leo"]?.done) return;
  const first = deliveries["escalated:leo"] ? "escalated" : "opened";
  const previous = deliveries[first + ":leo"];
  if (previous) {
    if (!previous.done && previous.attempts < 8) return first;
    return incident.state === "resolved" ? "resolved" : undefined;
  }

  const waiting = deliveries["waiting:leo"];
  const rule = incident.severity === "warning"
    ? await matchingRule(path, incident.signal, now, log) : undefined;
  if (!rule || incident.severity !== "warning") {
    return waiting && incident.severity === "critical" ? "escalated" : "opened";
  }
  if (exceedsLimit(incidents.records, incident, rule, incident.resolvedAt ?? now)) return "escalated";
  if (incident.state === "resolved") {
    deliveries["suppressed:leo"] = { done: true, ruleId: rule.id, at: now };
    await incidents.save(incident);
    log("notification_suppressed", { id: incident.id, channel: "leo", ruleId: rule.id });
  } else if (!waiting || waiting.ruleId !== rule.id) {
    deliveries["waiting:leo"] = { ruleId: rule.id, at: now };
    await incidents.save(incident);
  }
}

export async function leoPayload(incidents, incident, event, now) {
  const { id, signal, severity, openedAt, resolvedAt, feedbackId = null } = incident;
  const durationMs = Math.max(0, (resolvedAt ?? now) - openedAt);
  const evidence = incidents.latestSamples?.get(incident) ??
    (await incidents.detail(id))?.context.at(-1) ?? {};
  const net = evidence.checks?.network?.data;
  const diagnosis = net
    ? ` | CN ${net.domesticOk}/3, Global ${net.globalOk}/3, origin ${net.origin.status}, ${net.reason}`
    : "";
  const transfer = net?.downloads ? ["domestic", "global"].map(key => {
    const probe = net.downloads[key];
    return ` | ${key} GET ${probe?.status} ${probe?.ms ?? "?"}ms ${probe?.bytesPerSecond ?? "?"}B/s`;
  }).join("") : "";
  return {
    source: "zook-monitor", event,
    incident: { id, signal, severity, openedAt, durationMs, feedbackId },
    summary: `[Zook ${severity}] ${signal} ${event} (${durationMs} ms)${diagnosis}${transfer}`,
    evidence,
  };
}
