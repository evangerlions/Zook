import assert from "node:assert/strict";
import test from "node:test";
import { createApplication } from "../support/create-test-application.ts";
import { InMemoryDatabase } from "../../src/testing/in-memory-database.ts";
import type { OpsHealthStore } from "../../src/modules/ops/ops-health.ts";

const root = "/api/v1/ops";
const adminRoot = "/api/v1/admin";
const auth = (token: string) => ({ authorization: `Bearer ${token}` });

test("operations sessions rotate, preserve operator Admin access, and enforce monitor scope", async () => {
  const counts = { success: 12, failure: 1, timeout: 2, cancelled: 3, p95Ms: 250 };
  const cursors: Array<string | undefined> = [];
  const health: OpsHealthStore = {
    async sql() { return { status: "unavailable", pool: { total: 15, idle: 0, waiting: 5, checkoutMs: 1500 },
      blockers: { oldestIdleTransactionMs: 20000, blockedSessions: 3, requestLockWaiters: 3, requestLockOldestIdleMs: 20000 } }; },
    async feedback(cursor) {
      cursors.push(cursor);
      return { pendingReplies: 5, oldestPendingAt: null, items: [], nextCursor: null };
    },
    async llm() { return { windowMinutes: 15, business: counts, moderation: counts }; },
  };
  const runtime = await createApplication({ adminBasicAuth: { username: "admin", password: "fixture-password" },
    databaseFactory: seed => new class extends InMemoryDatabase {
      override getOpsHealthStore() { return health; }
    }(seed),
  });
  const call = (method: string, path: string, headers = {}, body?: unknown) => runtime.app.handle({ method, path, headers, body });
  assert.equal((await call("GET", root + "/sql")).statusCode, 401);
  const login = await call("POST", adminRoot + "/auth/login", {}, { username: "admin", password: "fixture-password" });
  const cookie = login.headers!["Set-Cookie"]!;
  assert.ok(cookie);
  const monitor = (await call("POST", root + "/sessions", { cookie }, { role: "monitor" })).body.data;
  const operator = (await call("POST", root + "/sessions", { cookie }, { role: "operator" })).body.data;
  const feedback = (await call("POST", root + "/sessions", { cookie }, { role: "feedback" })).body.data;
  assert.equal(feedback.role, "feedback");
  assert.equal((await call("GET", root + "/sql", auth(feedback.accessToken))).statusCode, 503);
  assert.equal((await call("GET", root + "/feedback", auth(feedback.accessToken))).body.data.pendingReplies, 5);
  assert.equal((await call("GET", root + "/llm", auth(feedback.accessToken))).body.data.business.p95Ms, 250);
  assert.equal(monitor.role, "monitor");
  const overview = adminRoot + "/metrics/overview";
  const query = { appId: "ai_novel", dateFrom: "2026-12-22", dateTo: "2026-12-22" };
  for (const session of [monitor, feedback, operator]) {
    const response = await runtime.app.handle({ method: "GET", path: overview, headers: auth(session.accessToken), query });
    assert.equal(response.statusCode, 200);
    assert.equal(response.body.data.items[0].date, query.dateFrom);
    assert.equal(typeof response.body.data.items[0].newUsers, "number");
  }
  assert.equal((await call("GET", overview)).statusCode, 401);
  assert.equal((await call("GET", overview, auth(monitor.accessToken))).statusCode, 400);
  const nextPage = await runtime.app.handle({ method: "GET", path: root + "/feedback",
    headers: auth(monitor.accessToken), query: { cursor: "opaque" } });
  assert.equal(nextPage.statusCode, 200);
  assert.equal(cursors.at(-1), "opaque");
  assert.deepEqual(nextPage.body.data.items, []);
  assert.equal(nextPage.body.data.nextCursor, null);
  const probe = await call("GET", root + "/sql", auth(monitor.accessToken));
  assert.equal(probe.statusCode, 503);
  assert.equal(probe.body.data.blockers.blockedSessions, 3);
  assert.equal((await call("GET", root + "/feedback", auth(monitor.accessToken))).body.data.pendingReplies, 5);
  assert.equal((await call("GET", root + "/llm", auth(monitor.accessToken))).body.data.business.p95Ms, 250);
  assert.equal((await call("GET", adminRoot + "/bootstrap", auth(operator.accessToken))).statusCode, 200);
  assert.equal((await call("POST", root + "/sessions", auth(operator.accessToken), { role: "operator" })).statusCode, 403);
  for (const [method, path] of [
    ["GET", adminRoot + "/bootstrap"], ["PUT", adminRoot + "/apps/common/llm-service"],
    ["POST", root + "/sessions"], ["GET", "/api/health"], ["DELETE", root + "/" + operator.sessionId],
    ["POST", root + "/feedback"], ["POST", overview], ["GET", adminRoot + "/metrics/pages"],
  ]) assert.equal((await call(method, path, { cookie, ...auth(monitor.accessToken) })).statusCode, 403);
  const refresh = () => call("POST", root + "/sessions/refresh", {}, { refreshToken: monitor.refreshToken });
  const results = await Promise.all([refresh(), refresh()]);
  assert.deepEqual(results.map(item => item.statusCode).sort(), [200, 401]);
  const rotated = results.find(item => item.statusCode === 200)!.body.data;
  assert.equal(rotated.sessionId, monitor.sessionId);
  assert.equal(rotated.role, "monitor");
  assert.equal((await call("GET", root + "/llm", auth(monitor.accessToken))).statusCode, 401);
  assert.equal((await call("DELETE", root + "/sessions/current", auth(rotated.accessToken))).statusCode, 200);
  assert.equal((await call("GET", root + "/llm", auth(rotated.accessToken))).statusCode, 401);
  assert.equal((await call("POST", root + "/sessions/refresh", {}, { refreshToken: rotated.refreshToken })).statusCode, 401);
});
