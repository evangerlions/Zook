import assert from "node:assert/strict";
import test from "node:test";
import { probePublic, publicPaths } from "./probes.mjs";

test("versioned and legacy config opt into gzip and validate the full body", async () => {
  for (const legacy of [false, true]) {
    const transport = async (_, { headers }) => {
      assert.equal(headers["x-app-version"], legacy ? undefined : "2.0.0");
      assert.equal(headers["accept-encoding"], "gzip");
      return Response.json({ data: { config: { private: "secret" } } });
    };
    const result = await probePublic("https://example.org", publicPaths.appConfig, { transport, legacy, deadlineMs: 6000 });
    assert.equal(result.status, "ok");
    assert.equal(result.deadlineMs, 6000);
    assert.ok(!JSON.stringify(result).includes("secret"));
  }
});
test("after headers, a stalled body retains timing and HTTP evidence", async () => {
  const transport = async () => ({ status: 200, ok: true, headers: new Headers({"content-encoding":"gzip"}),
    json: async () => { throw new DOMException("fixture", "TimeoutError"); } });
  const result = await probePublic("https://example.org", publicPaths.appConfig, { transport });
  assert.equal(result.status, "down");
  assert.equal(result.reason, "timeout");
  assert.equal(result.httpStatus, 200);
  assert.ok(result.headersMs >= 0);
  assert.equal(result.encoding, "gzip");
});
