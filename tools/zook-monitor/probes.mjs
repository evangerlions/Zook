import { ApiError } from "../zook-cli/client.mjs";

export const publicPaths = {
  process: "/api/health",
  appConfig: "/api/v1/ai_novel/public/config",
};

export async function probePublic(origin, path, { transport = fetch, deadlineMs = 3_000 } = {}) {
  const started = performance.now();
  try {
    const response = await transport(new URL(path, origin), {
      headers: { accept: "application/json", "cache-control": "no-cache" },
      signal: AbortSignal.timeout(deadlineMs), redirect: "error",
    });
    const body = await response.json().catch(error => {
      if (error.name !== "SyntaxError") throw error;
      return null;
    });
    const data = body?.data ?? body;
    const valid = path === publicPaths.process ? ["ok", "healthy"].includes(data?.status)
      : data?.config && typeof data.config === "object";
    return { status: response.ok && valid ? "ok" : "down", httpStatus: response.status,
      reason: response.ok && !valid ? "invalid_response" : undefined, ms: Math.round(performance.now() - started) };
  } catch (error) {
    return { status: "down", reason: ["TimeoutError", "AbortError"].includes(error.name) ? "timeout" : "network",
      ms: Math.round(performance.now() - started) };
  }
}

const count = value => Number.isFinite(value) && value >= 0;
const fields = (value, names) => value && names.every(key => count(value[key]));

function validOpsData(name, data) {
  if (name === "sql") {
    return ["ok", "unavailable"].includes(data?.status)
      && fields(data.pool, ["total", "idle", "waiting", "checkoutMs"])
      && (data.blockers === null || fields(data.blockers, ["oldestIdleTransactionMs", "blockedSessions",
        "requestLockWaiters", "requestLockOldestIdleMs"]));
  }
  if (name === "feedback") return count(data?.pendingReplies) &&
    (data.oldestPendingAt === null || Number.isFinite(Date.parse(data.oldestPendingAt)));
  const keys = ["success", "failure", "timeout", "cancelled"];
  return count(data?.windowMinutes) && fields(data.business, keys) && fields(data.moderation, keys);
}

async function opsRead(cli, name) {
  if (!cli) return { status: "not configured" };
  try {
    const data = await cli.call("GET", `/api/v1/ops/${name}`, { allowUnavailable: name === "sql" });
    if (!validOpsData(name, data)) return { status: "unknown", reason: "invalid_response" };
    return { status: data?.status === "unavailable" ? "down" : "ok", data };
  } catch (error) {
    const reason = error instanceof ApiError ? `http_${error.status}`
      : error?.code === "MONITOR_PROFILE_REQUIRED" ? "monitor_profile_required" : "unreachable";
    return { status: "unknown", reason };
  }
}

export async function sampleFast(origin, cli, options) {
  const [process, appConfig, sql] = await Promise.all([
    probePublic(origin, publicPaths.process, options),
    probePublic(origin, publicPaths.appConfig, options),
    opsRead(cli, "sql"),
  ]);
  return { process, appConfig, sql };
}

export async function sampleBusiness(cli) {
  const [feedback, llm] = await Promise.all([opsRead(cli, "feedback"), opsRead(cli, "llm")]);
  return { feedback, llm };
}

export function databaseBlocking(fast) {
  const { sql, process, appConfig } = fast;
  const appFailure = appConfig.reason === "timeout" || appConfig.httpStatus >= 500;
  return process.status === "ok" && appConfig.status === "down" && appFailure && sql.status === "down"
    && sql.data?.pool?.idle === 0 && sql.data.pool.waiting > 0
    && sql.data?.blockers?.requestLockWaiters >= 3 && sql.data.blockers.requestLockOldestIdleMs >= 15_000;
}

export function calculateSignals(readings, policy, now) {
  const { process, appConfig, sql, feedback, llm } = readings;
  const liveness = process.status === "down" || appConfig.status === "down" ? "down" : "ok";
  const pending = feedback?.data?.oldestPendingAt;
  const ageMs = pending ? now - Date.parse(pending) : 0;
  const unhealthyLlm = counts => {
    if (!counts) return "unknown";
    const errors = counts.failure + counts.timeout, total = counts.success + errors;
    if (total < policy.llmMinCalls) return "ok";
    return errors / total >= policy.llmErrorFraction ? "down" : "ok";
  };
  return {
    service: liveness,
    sql: sql.status === "ok" && sql.data?.blockers?.blockedSessions >= policy.sqlBlockedSessions
      && sql.data.blockers.oldestIdleTransactionMs >= policy.sqlIdleTransactionMs ? "down" : sql.status,
    feedback: feedback?.status === "ok" ? ageMs >= policy.feedbackAgeMs ? "down" : "ok" : "unknown",
    opsAccess: ["http_401", "http_403", "monitor_profile_required"].includes(sql.reason) ? "down"
      : sql.status === "ok" || sql.status === "down" ? "ok" : "unknown",
    llm: unhealthyLlm(llm?.data?.business),
    compaction: !llm?.data?.compaction ? "unknown" : llm.data.compaction.failed >= 2 ? "down" : "ok",
    moderation: unhealthyLlm(llm?.data?.moderation),
  };
}
