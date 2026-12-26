import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test from "node:test";
import { createApplication } from "../support/create-test-application.ts";

const attempt = () => randomBytes(32).toString("base64url");
const appId = "ai_novel";

async function setup() {
  const { app, services } = await createApplication();
  await services.appRegistryService.ensureMembership(appId, "user_alice");
  const original = await services.authService.issueSession("user_alice", appId);
  const send = (token: string, key?: string, clientType = "app") =>
    app.handle({
      method: "POST",
      path: "/api/v1/auth/refresh",
      headers: {
        "x-platform": "android", "x-app-region": "CN",
        ...(key !== undefined ? { "X-Refresh-Attempt": key } : {}),
      },
      body: { appId, clientType, refreshToken: token },
    });
  return { send, original, ...services };
}

test("native retries recover a single active successor and never rotate it a second time", async () => {
  const { send, original, refreshTokenStore } = await setup();
  const id = attempt();
  const [first, concurrent] = await Promise.all([send(original.refreshToken, id), send(original.refreshToken, id)]);
  assert.equal(first.statusCode, 200);
  assert.equal(concurrent.statusCode, 200);
  assert.equal(original.expiresIn, 3600);
  assert.equal(Math.max(first.body.data.expiresIn, concurrent.body.data.expiresIn), 3600);
  const next = first.body.data.refreshToken;
  assert.ok(next && concurrent.body.data.refreshToken === next);
  assert.equal((await send(original.refreshToken)).statusCode, 401);
  assert.equal((await send(original.refreshToken, attempt())).statusCode, 401);
  assert.equal((await send(original.refreshToken, id, "web")).statusCode, 401);
  assert.equal((await send(next, id)).statusCode, 401);
  assert.equal((await send(original.refreshToken, id)).statusCode, 200);
  assert.equal((await refreshTokenStore.listByUserAndApp(appId, "user_alice")).length, 2);
  assert.equal((await send(next, attempt())).statusCode, 200);
  assert.equal((await send(original.refreshToken, id)).statusCode, 401);
});

test("older clients have no grace period and malformed attempts never consume a token", async () => {
  const { send, original } = await setup();
  assert.equal((await send(original.refreshToken, "not-an-attempt")).statusCode, 400);
  assert.equal((await send(original.refreshToken)).statusCode, 200);
  assert.equal((await send(original.refreshToken, attempt())).statusCode, 401);
});

test("native recovery is time bounded, identity scoped and invalidated by logout", async () => {
  const { authService, appRegistryService, original, tokenService } = await setup();
  const now = new Date();
  const command = { appId, refreshToken: original.refreshToken, aiNovelAppRefreshAttempt: attempt() };
  const next = await authService.refresh(command, now);
  const replay = await authService.refresh(command, new Date(+now + 119000));
  assert.ok(replay.refreshToken === next.refreshToken);
  assert.equal(replay.expiresIn, next.expiresIn - 119);
  const revoked = { code: "AUTH_REFRESH_TOKEN_REVOKED" };
  await assert.rejects(authService.refresh(command, new Date(+now + 120000)), revoked);
  await appRegistryService.ensureMembership(appId, "user_bob");
  const other = await authService.issueSession("user_bob", appId);
  await assert.rejects(authService.refresh({ ...command, refreshToken: other.refreshToken }), revoked);
  await authService.logout({ appId, scope: "current", refreshToken: next.refreshToken },
    tokenService.verifyAccessToken(next.accessToken));
  await assert.rejects(authService.refresh(command), revoked);
});
