import assert from "node:assert/strict";
import test from "node:test";
import { InMemoryKVBackend, KVManager } from "../../src/infrastructure/kv/kv-manager.ts";
import { OpsSessions } from "../../src/modules/ops/ops-sessions.ts";

const minuteMs = 60_000;
const dayMs = 24 * 60 * minuteMs;
const start = Date.UTC(2026, 0, 1);
const unauthorized = { statusCode: 401, code: "ADMIN_AUTH_REQUIRED" };

async function fixture() {
  let now = start;
  const backend = new InMemoryKVBackend();
  const kv = await KVManager.create({ backend });
  const sessions = new OpsSessions(kv, () => now);
  return { backend, sessions, onDay: (day: number) => { now = start + day * dayMs; } };
}

test("monitor refresh extends the session beyond its original 30-day deadline", async t => {
  const { backend, sessions, onDay } = await fixture();
  const initial = await sessions.issue("admin", "monitor");
  assert.equal(Date.parse(initial.refreshExpiresAt), start + 30 * dayMs);

  onDay(29);
  const atomic = t.mock.method(backend, "applyAtomic");
  const renewed = await sessions.refresh(initial.refreshToken);
  assert.equal(renewed.sessionId, initial.sessionId);
  assert.equal(Date.parse(renewed.refreshExpiresAt), start + 59 * dayMs);
  assert.equal(Date.parse(renewed.accessExpiresAt), start + 29 * dayMs + 10 * minuteMs);
  assert.equal(atomic.mock.calls[0]?.arguments[0].set[0]?.ttlSeconds, 30 * dayMs / 1000);
  await assert.rejects(sessions.refresh(initial.refreshToken), unauthorized);

  onDay(31);
  const active = await sessions.refresh(renewed.refreshToken);
  assert.equal(Date.parse(active.refreshExpiresAt), start + 61 * dayMs);
  assert.equal((await sessions.access(active.accessToken)).opsRole, "monitor");

  onDay(61);
  await assert.rejects(sessions.refresh(active.refreshToken), unauthorized);
});

for (const role of ["feedback", "operator"] as const) {
  test(`${role} refresh retains its original seven-day deadline and role`, async () => {
    const { sessions, onDay } = await fixture();
    const initial = await sessions.issue("admin", role);
    assert.equal(Date.parse(initial.refreshExpiresAt), start + 7 * dayMs);
    onDay(6);
    const rotated = await sessions.refresh(initial.refreshToken);
    assert.equal(rotated.refreshExpiresAt, initial.refreshExpiresAt);
    assert.equal((await sessions.access(rotated.accessToken)).opsRole, role);
    onDay(7);
    await assert.rejects(sessions.refresh(rotated.refreshToken), unauthorized);
  });
}
