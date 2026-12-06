import { createServer } from "node:http";
let state = "outage";
createServer((req, res) => {
  const url = new URL(req.url, "http://localhost");
  res.setHeader("access-control-allow-origin", "http://localhost:57381");
  res.setHeader("content-type", "application/json");
  if (url.pathname === "/fixture/state") {
    state = url.searchParams.get("value");
    return res.end("{}");
  }
  if (url.pathname === "/monitor/incident") {
    return res.end(JSON.stringify({ id: "fixture", state: "open", severity: "critical",
      context: [{ sampledAt: "2026-12-06T02:00:00Z", checks: { appConfig: { status: "down", httpStatus: 503 } } }] }));
  }
  if (state === "broken") return res.writeHead(503).end("{}");
  const open = state === "outage";
  const checks = {
    process: { status: "ok", httpStatus: 200, ms: 23 },
    appConfig: { status: open ? "down" : "ok", httpStatus: open ? 503 : 200, ms: 85 },
    sql: { status: open ? "down" : "ok", data: {
      pool: { idle: open ? 0 : 11, total: 15, waiting: open ? 12 : 0, checkoutMs: open ? 1500 : 4 },
      blockers: { blockedSessions: open ? 14 : 0, oldestIdleTransactionMs: open ? 18754 : 0 } } },
    feedback: { status: "ok", data: { pendingReplies: 3, oldestPendingAt: "2026-12-05T03:00:00Z" } },
    llm: { status: "ok", data: { windowMinutes: 15,
      business: { success: 105, failure: 1, timeout: 1, cancelled: 5 },
      moderation: { success: 212, failure: 0, timeout: 2, cancelled: 0 } } },
  };
  res.end(JSON.stringify({ origin: "https://zook.example", sampledAt: Date.now(), stale: state === "late", checks,
    incidents: state === "empty" ? [] : [{ id: "fixture", signal: "service", severity: "critical",
      state: open ? "open" : "resolved", openedAt: Date.now() - 60_000, investigation: "pending" }],
    automation: { ops: true, codex: true },
  }));
}).listen(57382, "127.0.0.1");
