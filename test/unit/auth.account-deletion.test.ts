import assert from "node:assert/strict";
import test from "node:test";
import { buildDefaultSeed } from "../../src/infrastructure/database/prisma/default-seed.ts";
import { createApplication } from "../support/create-test-application.ts";
import { type RegistrationEmailSender } from "../../src/services/tencent-ses-registration-email.service.ts";


function createFakeRegistrationSender(sent: { email: string; code: string }[]): RegistrationEmailSender {
  return {
    async sendTemplateEmail() {
      return { provider: "tencent_ses" };
    },
    async sendVerificationCode(command) {
      sent.push({ email: command.email, code: command.code });
      return { provider: "tencent_ses" };
    },
  };
}

async function loginAlice(runtime: Awaited<ReturnType<typeof createApplication>>, appId = "app_a") {
  const response = await runtime.app.handle({
    method: "POST",
    path: "/api/v1/auth/login",
    headers: {},
    body: {
      appId,
      account: "alice@example.com",
      password: "Password1234",
      clientType: "app",
    },
    ipAddress: "198.51.100.80",
  });

  assert.equal(response.statusCode, 200);
  return response.body.data;
}

test("users/me/delete marks membership deleted, clears app-scoped runtime data, and revokes sessions", async () => {
  const runtime = await createApplication();
  const session = await loginAlice(runtime);

  runtime.database.analyticsEvents.push({
    id: "evt_alice_a",
    appId: "app_a",
    userId: "user_alice",
    platform: "web",
    sessionId: "session_a",
    pageKey: "settings",
    eventName: "page_view",
    occurredAt: "2026-04-01T00:00:00.000Z",
    receivedAt: "2026-04-01T00:00:00.000Z",
    metadata: {},
  });
  runtime.database.analyticsEvents.push({
    id: "evt_alice_b",
    appId: "app_b",
    userId: "user_alice",
    platform: "web",
    sessionId: "session_b",
    pageKey: "settings",
    eventName: "page_view",
    occurredAt: "2026-04-01T00:00:00.000Z",
    receivedAt: "2026-04-01T00:00:00.000Z",
    metadata: {},
  });
  runtime.database.files.push({
    id: "file_alice_a",
    appId: "app_a",
    ownerUserId: "user_alice",
    storageKey: "app_a/user_alice/avatar.png",
    mimeType: "image/png",
    sizeBytes: 42,
    status: "CONFIRMED",
    createdAt: "2026-04-01T00:00:00.000Z",
  });
  runtime.database.notificationJobs.push({
    id: "job_alice_a",
    appId: "app_a",
    recipientUserId: "user_alice",
    channel: "email",
    payload: {},
    status: "PENDING",
    retryCount: 0,
  });
  runtime.database.clientLogUploadTasks.push({
    id: "task_alice_a",
    appId: "app_a",
    userId: "user_alice",
    keyId: "local-k1",
    status: "PENDING",
    createdAt: "2026-04-01T00:00:00.000Z",
  });
  runtime.database.clientLogUploads.push({
    id: "upload_alice_a",
    taskId: "task_alice_a",
    appId: "app_a",
    userId: "user_alice",
    keyId: "local-k1",
    encryption: "aes-256-gcm",
    contentEncoding: "ndjson+gzip",
    nonceBase64: "nonce",
    encryptedBytes: 10,
    acceptedCount: 1,
    rejectedCount: 0,
    uploadedAt: "2026-04-01T00:00:00.000Z",
  });
  runtime.database.clientLogLines.push({
    id: "line_alice_a",
    uploadId: "upload_alice_a",
    taskId: "task_alice_a",
    appId: "app_a",
    userId: "user_alice",
    payload: {},
    createdAt: "2026-04-01T00:00:00.000Z",
  });
  runtime.database.auditLogs.push({
    id: "audit_keep",
    appId: "app_a",
    actorUserId: "user_alice",
    action: "test.audit.keep",
    resourceType: "user",
    resourceOwnerUserId: "user_alice",
    payload: {},
    createdAt: "2026-04-01T00:00:00.000Z",
  });
  runtime.database.feedbackRecords.push({
    id: "feedback_alice_a",
    appId: "app_a",
    userId: "user_alice",
    message: "Feedback should be removed with app account deletion.",
    messageHash: "hash_alice_a",
    status: "new",
    attachmentCount: 1,
    metadata: {},
    createdAt: "2026-04-01T00:00:00.000Z",
    updatedAt: "2026-04-01T00:00:00.000Z",
  });
  runtime.database.feedbackRecords.push({
    id: "feedback_alice_b",
    appId: "app_b",
    userId: "user_alice",
    message: "Feedback in another app should be retained.",
    messageHash: "hash_alice_b",
    status: "new",
    attachmentCount: 0,
    metadata: {},
    createdAt: "2026-04-01T00:00:00.000Z",
    updatedAt: "2026-04-01T00:00:00.000Z",
  });
  runtime.database.feedbackAttachments.push({
    id: "feedback_attachment_alice_a",
    feedbackId: "feedback_alice_a",
    appId: "app_a",
    userId: "user_alice",
    fileName: "screen.png",
    mimeType: "image/png",
    sizeBytes: 42,
    storagePath: "feedback/app_a/feedback_alice_a/screen.png",
    createdAt: "2026-04-01T00:00:00.000Z",
  });

  const response = await runtime.app.handle({
    method: "POST",
    path: "/api/v1/users/me/delete",
    headers: {
      authorization: `Bearer ${session.accessToken}`,
      "x-app-id": "app_a",
    },
    body: {
      appId: "app_a",
      confirmation: "DELETE",
    },
  });

  assert.equal(response.statusCode, 200);
  assert.deepEqual(response.body.data, {
    deleted: true,
    revokedSessions: 1,
  });
  assert.equal(runtime.database.findAppUser("app_a", "user_alice")?.status, "DELETED");
  assert.equal(runtime.database.findUserById("user_alice")?.status, "ACTIVE");
  assert.equal(runtime.database.userRoles.some((item) => item.appId === "app_a" && item.userId === "user_alice"), false);
  assert.equal(runtime.database.analyticsEvents.some((item) => item.id === "evt_alice_a"), false);
  assert.equal(runtime.database.analyticsEvents.some((item) => item.id === "evt_alice_b"), true);
  assert.equal(runtime.database.files.some((item) => item.id === "file_alice_a"), false);
  assert.equal(runtime.database.notificationJobs.some((item) => item.id === "job_alice_a"), false);
  assert.equal(runtime.database.clientLogUploadTasks.some((item) => item.id === "task_alice_a"), false);
  assert.equal(runtime.database.clientLogUploads.some((item) => item.id === "upload_alice_a"), false);
  assert.equal(runtime.database.clientLogLines.some((item) => item.id === "line_alice_a"), false);
  assert.equal(runtime.database.feedbackRecords.some((item) => item.id === "feedback_alice_a"), false);
  assert.equal(runtime.database.feedbackAttachments.some((item) => item.id === "feedback_attachment_alice_a"), false);
  assert.equal(runtime.database.feedbackRecords.some((item) => item.id === "feedback_alice_b"), true);
  assert.equal(runtime.database.auditLogs.some((item) => item.id === "audit_keep"), true);

  const meResponse = await runtime.app.handle({
    method: "GET",
    path: "/api/v1/users/me",
    headers: {
      authorization: `Bearer ${session.accessToken}`,
      "x-app-id": "app_a",
    },
  });
  assert.equal(meResponse.statusCode, 401);
  assert.equal(meResponse.body.code, "AUTH_INVALID_TOKEN");

  const refreshResponse = await runtime.app.handle({
    method: "POST",
    path: "/api/v1/auth/refresh",
    headers: {},
    body: {
      appId: "app_a",
      refreshToken: session.refreshToken,
      clientType: "app",
    },
  });
  assert.equal(refreshResponse.statusCode, 401);
  assert.equal(refreshResponse.body.code, "AUTH_REFRESH_TOKEN_REVOKED");
});

test("deleted app membership prevents automatic rejoin for the same account", async () => {
  const runtime = await createApplication();
  const session = await loginAlice(runtime);

  const deleteResponse = await runtime.app.handle({
    method: "POST",
    path: "/api/v1/users/me/delete",
    headers: {
      authorization: `Bearer ${session.accessToken}`,
      "x-app-id": "app_a",
    },
    body: {
      appId: "app_a",
      confirmation: "DELETE",
    },
  });
  assert.equal(deleteResponse.statusCode, 200);

  const loginAgainResponse = await runtime.app.handle({
    method: "POST",
    path: "/api/v1/auth/login",
    headers: {},
    body: {
      appId: "app_a",
      account: "alice@example.com",
      password: "Password1234",
      clientType: "app",
    },
    ipAddress: "198.51.100.81",
  });

  assert.equal(loginAgainResponse.statusCode, 403);
  assert.equal(loginAgainResponse.body.code, "APP_MEMBER_DELETED");
});

test("users/me/delete requires DELETE confirmation with localized public error", async () => {
  const runtime = await createApplication();
  const session = await loginAlice(runtime);

  const response = await runtime.app.handle({
    method: "POST",
    path: "/api/v1/users/me/delete",
    headers: {
      authorization: `Bearer ${session.accessToken}`,
      "x-app-id": "app_a",
      "accept-language": "zh-CN",
    },
    body: {
      appId: "app_a",
      confirmation: "delete",
    },
  });

  assert.equal(response.statusCode, 400);
  assert.equal(response.body.code, "AUTH_ACCOUNT_DELETE_CONFIRMATION_INVALID");
  assert.equal(response.body.message, "请输入 DELETE 以确认注销账号。");
  assert.equal(runtime.database.findAppUser("app_a", "user_alice")?.status, "ACTIVE");
});


test("D2: 同邮箱再注册为全新空账户——旧账户 DELETED 不可重开、不做同名合并与数据找回", async () => {
  const sent: { email: string; code: string }[] = [];
  const seed = buildDefaultSeed(undefined, { includeLightTick: true });
  seed.appUsers.push({ id: "lighttick-alice-d2", appId: "lighttick", userId: "user_alice",
    status: "ACTIVE", accountRegion: "UNKNOWN", joinedAt: "2026-04-01T00:00:00.000Z" });
  const runtime = await createApplication({ seed, lighttickEnabled: true,
    registrationCodeGenerator: () => "123456",
    registrationEmailSender: createFakeRegistrationSender(sent),
  });
  const session = await loginAlice(runtime, "lighttick");

  runtime.database.feedbackRecords.push({
    id: "feedback_d2_before",
    appId: "lighttick",
    userId: "user_alice",
    message: "Pre-deletion record must not be inherited by the fresh account.",
    messageHash: "hash_d2_before",
    status: "new",
    attachmentCount: 0,
    metadata: {},
    createdAt: "2026-04-01T00:00:00.000Z",
    updatedAt: "2026-04-01T00:00:00.000Z",
  });

  const deleteResponse = await runtime.app.handle({
    method: "POST",
    path: "/api/v1/users/me/delete",
    headers: {
      authorization: `Bearer ${session.accessToken}`,
      "x-app-id": "lighttick",
    },
    body: { appId: "lighttick", confirmation: "DELETE" },
  });
  assert.equal(deleteResponse.statusCode, 200);
  assert.equal(runtime.database.findAppUser("lighttick", "user_alice")?.status, "DELETED");

  const sendCodeResponse = await runtime.app.handle({
    method: "POST",
    path: "/api/v1/auth/register/email-code",
    headers: {},
    body: { appId: "lighttick", email: "alice@example.com" },
    ipAddress: "198.51.100.82",
  });
  assert.equal(sendCodeResponse.statusCode, 200);

  const registerResponse = await runtime.app.handle({
    method: "POST",
    path: "/api/v1/auth/register",
    headers: {},
    body: {
      appId: "lighttick",
      email: "alice@example.com",
      password: "Password5678",
      emailCode: "123456",
      clientType: "app",
    },
    ipAddress: "198.51.100.82",
  });
  assert.equal(registerResponse.statusCode, 200);

  const freshUser = registerResponse.body.data.user;
  assert.notEqual(freshUser.id, "user_alice");
  assert.equal(freshUser.email, "alice@example.com");
  assert.equal(runtime.database.findUserByAccount("alice@example.com")?.id, "user_alice");
  assert.equal((await loginAlice(runtime)).user.id, "user_alice");

  // 旧账户保持 DELETED 终态，不可重开；旧数据随注销清理且不被找回
  assert.equal(runtime.database.findAppUser("lighttick", "user_alice")?.status, "DELETED");
  assert.equal(runtime.database.feedbackRecords.some((item) => item.id === "feedback_d2_before"), false);
  // 全新会员、空数据：不做同名合并、不做数据找回
  assert.equal(runtime.database.findAppUser("lighttick", freshUser.id)?.status, "ACTIVE");
  assert.equal(runtime.database.feedbackRecords.some((item) => item.userId === freshUser.id), false);
  assert.equal(runtime.database.analyticsEvents.some((item) => item.userId === freshUser.id), false);

  // 新密码可登录；旧密码、旧 token 均不可用
  const newLogin = await runtime.app.handle({
    method: "POST",
    path: "/api/v1/auth/login",
    headers: {},
    body: {
      appId: "lighttick",
      account: "alice@example.com",
      password: "Password5678",
      clientType: "app",
    },
    ipAddress: "198.51.100.83",
  });
  assert.equal(newLogin.statusCode, 200);
  assert.equal(newLogin.body.data.user.id, freshUser.id);

  const oldPasswordLogin = await runtime.app.handle({
    method: "POST",
    path: "/api/v1/auth/login",
    headers: {},
    body: {
      appId: "lighttick",
      account: "alice@example.com",
      password: "Password1234",
      clientType: "app",
    },
    ipAddress: "198.51.100.84",
  });
  assert.equal(oldPasswordLogin.statusCode, 401);

  const oldTokenResponse = await runtime.app.handle({
    method: "GET",
    path: "/api/v1/users/me",
    headers: {
      authorization: `Bearer ${session.accessToken}`,
      "x-app-id": "lighttick",
    },
  });
  assert.equal(oldTokenResponse.statusCode, 401);
});

test("D2: 邮箱仍属未注销账户时注册维持冲突拒绝", async () => {
  const sent: { email: string; code: string }[] = [];
  const runtime = await createApplication({
    registrationCodeGenerator: () => "123456",
    registrationEmailSender: createFakeRegistrationSender(sent),
  });
  await loginAlice(runtime);

  const sendCodeResponse = await runtime.app.handle({
    method: "POST",
    path: "/api/v1/auth/register/email-code",
    headers: {},
    body: { appId: "app_a", email: "alice@example.com" },
    ipAddress: "198.51.100.85",
  });
  assert.equal(sendCodeResponse.statusCode, 200);

  const registerResponse = await runtime.app.handle({
    method: "POST",
    path: "/api/v1/auth/register",
    headers: {},
    body: {
      appId: "app_a",
      email: "alice@example.com",
      password: "Password5678",
      emailCode: "123456",
      clientType: "app",
    },
    ipAddress: "198.51.100.85",
  });
  assert.equal(registerResponse.statusCode, 409);
  assert.equal(registerResponse.body.code, "AUTH_ACCOUNT_ALREADY_EXISTS");
});
