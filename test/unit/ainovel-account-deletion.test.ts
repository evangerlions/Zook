import assert from "node:assert/strict";
import test from "node:test";
import { createApplication } from "../support/create-test-application.ts";
import { graceMs, purgeDueAccounts } from "../../src/modules/ai-novel/account-deletion.ts";

const appId = "ai_novel";
const userId = "user_alice";
const deletion = { appId, userId, confirmation: "DELETE" };
const credentials = { appId, account: "alice@example.com", password: "Password1234", clientType: "app" };

function tokens(response: { body: { data?: unknown } }) {
  return response.body.data as { accessToken: string; refreshToken: string };
}

test("legacy delete revokes both devices, only an approved interactive login restores access", async t => {
  const runtime = await createApplication();
  t.after(() => runtime.close());
  const { app, database, services } = runtime;
  const post = (name: string, body: object, token?: string, region = "CN") =>
    app.handle({ method: "POST", path: "/api/v1/" + name, body, ipAddress: "198.51.100.10",
      headers: { "x-app-id": appId, "x-app-version": "1.8.0+1080000", "x-platform": "android",
        "x-app-region": region, ...(token ? { authorization: "Bearer " + token } : {}) } });
  const first = await post("auth/login", credentials);
  const second = await post("auth/login", credentials);
  assert.equal(first.statusCode, 200);
  assert.equal(second.statusCode, 200);
  const me = (token: string) => app.handle({ method: "GET", path: "/api/v1/users/me",
    headers: { authorization: "Bearer " + token, "x-app-id": appId } });
  const status = async () => (await database.findAppUser(appId, userId))?.status;
  const deleted = await post("users/me/delete", { appId, confirmation: "DELETE" }, tokens(first).accessToken);
  assert.equal(deleted.statusCode, 200);
  assert.equal((deleted.body.data as { deleted: boolean }).deleted, true);
  assert.equal(await status(), "PENDING_DELETION");
  for (const session of [first, second]) {
    assert.equal((await me(tokens(session).accessToken)).statusCode, 401);
    assert.equal((await post("auth/refresh", {
      appId, refreshToken: tokens(session).refreshToken, clientType: "app",
    })).statusCode, 401);
  }
  await assert.rejects(services.appRegistryService.ensureMembership(appId, userId));
  assert.equal((await post("auth/login", { ...credentials, password: "wrong" })).statusCode, 401);
  assert.equal((await post("auth/login", credentials, undefined, "GLOBAL")).statusCode, 403);
  assert.equal(await status(), "PENDING_DELETION");
  const restored = await post("auth/login", credentials);
  assert.equal(restored.statusCode, 200);
  assert.equal(await status(), "ACTIVE");
  assert.equal((await me(tokens(restored).accessToken)).statusCode, 200);
  assert.equal((await me(tokens(first).accessToken)).statusCode, 401);
  const afterDeadline = new Date(Date.now() + graceMs + 60000);
  assert.deepEqual(await database.aiNovelDeletions.due(afterDeadline), []);
  // A stale cleanup job by itself must never authorize deleting an active account.
  await database.aiNovelDeletions.schedule(userId, new Date());
  await purgeDueAccounts(database, runtime.logger, afterDeadline);
  assert.equal(await status(), "ACTIVE");
});

test("deadline is exclusive, does not slide on retry, and expired accounts cannot return before cleanup", async t => {
  const runtime = await createApplication();
  t.after(() => runtime.close());
  const { services: { authService, appRegistryService }, database } = runtime;
  const now = new Date(Date.now() - graceMs);
  const deadline = new Date(now.getTime() + graceMs);
  const last = new Date(deadline.getTime() - 1);
  await appRegistryService.ensureMembership(appId, userId);
  await authService.deleteCurrentAppAccount(deletion, now);
  await appRegistryService.restoreAfterVerifiedLogin(userId, last);
  await authService.deleteCurrentAppAccount(deletion, now);
  await assert.rejects(authService.deleteCurrentAppAccount(deletion, last));
  await purgeDueAccounts(database, runtime.logger, last);
  assert.equal((await database.findAppUser(appId,userId))?.status, "PENDING_DELETION");
  await assert.rejects(appRegistryService.restoreAfterVerifiedLogin(userId, deadline));
  const denied = await runtime.app.handle({ method: "POST", path: "/api/v1/auth/login",
    body: credentials, headers: {}, ipAddress: "198.51.100.10" });
  assert.equal(denied.body.code, "APP_MEMBER_DELETED");
  await purgeDueAccounts(database, runtime.logger, deadline);
  assert.equal((await database.findAppUser(appId,userId))?.status, "DELETED");
  assert.equal((await database.findAppUser("app_a",userId))?.status, "ACTIVE");
  await assert.rejects(appRegistryService.restoreAfterVerifiedLogin(userId, deadline));
});

test("requesting an SMS code does not cancel deletion, signing in with it does", async t => {
  const runtime = await createApplication({
    registrationCodeGenerator: () => "123456",
    smsVerificationSender: { async sendVerificationCode({ phoneNumber }) {
      return { provider: "tencent_sms", phoneNumber };
    } },
  });
  t.after(() => runtime.close());
  await runtime.services.appRegistryService.ensureMembership(appId, userId);
  await runtime.app.identityAuth!.directory.bind(appId, userId, "phone", "+8618710100985");
  await runtime.services.authService.deleteCurrentAppAccount(deletion);
  const sms = (path: string, extra = {}) => runtime.app.handle({
    method: "POST", path: "/api/v1/auth/login/" + path, ipAddress: "198.51.100.70",
    headers: { "x-platform": "android", "x-app-region": "CN", "x-app-version": "1.9.0" },
    body: { appId, phone: "18710100985", phoneNa: "+86", ...extra },
  });
  assert.equal((await sms("sms-code")).statusCode, 200);
  assert.equal((await runtime.database.findAppUser(appId, userId))?.status, "PENDING_DELETION");
  const result = await sms("sms", { smsCode: "123456", clientType: "app" });
  assert.equal(result.statusCode, 200);
  assert.equal((await runtime.database.findAppUser(appId, userId))?.status, "ACTIVE");
});

test("a QR confirmation from before deletion cannot issue a session after re-login", async t => {
  const runtime = await createApplication();
  t.after(() => runtime.close());
  const post = (path: string, body: object, access?: string) => runtime.app.handle({
    method: "POST", path: "/api/v1/" + path, body: { appId, ...body },
    headers: { "x-app-region": "CN", ...(access ? { authorization: "Bearer " + access } : {}) },
  });
  const original = tokens(await post("auth/login", credentials));
  const qr = (await post("auth/qr-logins", {})).body.data as {
    loginId: string; pollToken: string; qrContent: string;
  };
  const path = "auth/qr-logins/" + qr.loginId;
  const scanToken = new URL(qr.qrContent).searchParams.get("scanToken");
  assert.equal((await post(path + "/confirm", { scanToken }, original.accessToken)).statusCode, 200);
  assert.equal((await post("users/me/delete", { confirmation: "DELETE" }, original.accessToken)).statusCode, 200);
  assert.equal((await post("auth/login", credentials)).statusCode, 200);
  const response = await runtime.app.handle({
    method: "GET", path: "/api/v1/" + path, headers: {}, query: { appId, pollToken: qr.pollToken },
  });
  assert.equal(response.body.code, "AUTH_QR_LOGIN_EXPIRED");
  assert.equal(response.headers?.["Set-Cookie"], undefined);
});
