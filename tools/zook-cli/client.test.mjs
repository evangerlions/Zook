import assert from "node:assert/strict";
import test from "node:test";
import { apiUrl, ZookClient, serverOrigin } from "./client.mjs";

function fixture(routes) {
  let saved;
  const vault = { exclusive: action => action(), read: async () => saved, write: async value => { saved = value; }, clear: async () => { saved = null; } };
  const requests = [];
  const transport = async (url, options) => {
    requests.push({ path: url.pathname, ...options });
    const next = routes.shift();
    assert.ok(next, "unexpected network call");
    return Response.json(next.data, { ...next.options });
  };
  return { client: new ZookClient({ origin: "https://example.test", vault, transport, now: () => 0 }), requests };
}

const credentials = { accessToken: "fixture-access", refreshToken: "fixture-refresh", role: "operator",
  sessionId: "fixture-session", accessExpiresAt: "1970-01-01T00:10:00Z", refreshExpiresAt: "1970-01-08T00:00:00Z" };

test("operator forwards verification unchanged and avoids replaying an Admin write", async () => {
  const { client, requests } = fixture([
    { data: {}, options: { headers: { "set-cookie": "adminSession=fixture; HttpOnly" } } },
    { data: { data: credentials } }, { data: {} }, { data: {} }, { data: {} },
    { data: { code: "ADMIN_AUTH_REQUIRED" }, options: { status: 401 } },
  ]);
  const status = await client.login("operator", { username: "fixture", password: "fixture" });
  assert.equal(Object.hasOwn(status, "refreshToken"), false);
  await assert.rejects(client.call("PUT", "/api/v1/admin/apps/common/llm-service", {
    body: { revision: 9 }, verification: { operation: "config.write", code: "012345" },
  }), { status: 401 });
  assert.equal(requests.at(-2).path, "/api/v1/admin/sensitive-operations/verify");
  assert.deepEqual(JSON.parse(requests.at(-2).body), { operation: "config.write", code: "012345" });
  assert.equal(requests.at(-1).headers.authorization, "Bearer fixture-access");
  assert.equal(requests.at(-1).redirect, "error");
  assert.equal(requests.length, 6);
});

test("sends credentials only to the configured Admin or Operations origin", () => {
  const origin = serverOrigin("https://example.test/");
  for (const path of ["//evil.test/api/v1/admin/apps", "/api/v1/admin/../private", "/api\\v1/admin/x", "/api/v1/admin/a%2f.."]) {
    assert.throws(() => apiUrl(origin, path));
  }
  assert.throws(() => serverOrigin("http://example.test"));
  assert.equal(apiUrl(origin, "/api/v1/admin/apps?q=%2F").origin, origin);
});

test("feedback login explicitly requests the limited feedback role", async () => {
  const { client, requests } = fixture([
    { data: {}, options: { headers: { "set-cookie": "adminSession=fixture; HttpOnly" } } },
    { data: { data: { ...credentials, role: "feedback" } } },
    { data: {} },
  ]);
  const status = await client.login("feedback", { username: "fixture", password: "fixture" });
  assert.equal(status.role, "feedback");
  assert.deepEqual(JSON.parse(requests[1].body), { role: "feedback" });
});
