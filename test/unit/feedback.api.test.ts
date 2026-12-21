import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createApplication } from "../support/create-test-application.ts";
import { FeedbackService } from "../../src/services/feedback.service.ts";
import { InMemoryDatabase } from "../../src/testing/in-memory-database.ts";
import { PersistentFileStore } from "../../src/infrastructure/files/persistent-file-store.ts";

async function loginAiNovel(runtime: Awaited<ReturnType<typeof createApplication>>) {
  return await runtime.services.authService.login({
    appId: "ai_novel",
    account: "alice@example.com",
    password: "Password1234",
  });
}

async function loginAdmin(runtime: Awaited<ReturnType<typeof createApplication>>) {
  const response = await runtime.app.handle({
    method: "POST",
    path: "/api/v1/admin/auth/login",
    headers: {},
    body: {
      username: "admin",
      password: "AdminPass123!",
    },
  });
  assert.equal(response.statusCode, 200);
  const cookie = response.headers?.["Set-Cookie"];
  assert.ok(cookie);
  return cookie;
}

function tempStorageRoot() {
  return mkdtempSync(join(tmpdir(), "zook-feedback-"));
}

function samplePngBase64() {
  return "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAFgwJ/lH2m8QAAAABJRU5ErkJggg==";
}

function samplePngBytes() {
  return Buffer.from(samplePngBase64(), "base64");
}

test("AI Novel feedback requires auth", async () => {
  const runtime = await createApplication();

  const response = await runtime.app.handle({
    method: "POST",
    path: "/api/v1/ai_novel/feedback",
    headers: {},
    body: {
      message: "hello",
    },
  });

  assert.equal(response.statusCode, 401);
});

test("AI Novel feedback rejects empty text and picture-only submissions", async () => {
  const runtime = await createApplication();
  const session = await loginAiNovel(runtime);

  for (const body of [
    { message: "   " },
    { message: "Too short feedback" },
    {
      message: "",
      attachments: [
        {
          fileName: "screen.png",
          mimeType: "image/png",
          contentBase64: samplePngBase64(),
          sizeBytes: samplePngBytes().length,
        },
      ],
    },
  ]) {
    const response = await runtime.app.handle({
      method: "POST",
      path: "/api/v1/ai_novel/feedback",
      headers: {
        authorization: `Bearer ${session.accessToken}`,
      },
      body,
      ipAddress: "198.51.100.44",
    });

    assert.equal(response.statusCode, 400);
    assert.equal(response.body.code, "REQ_INVALID_BODY");
  }
  assert.equal(runtime.database.feedbackRecords.length, 0);
});

test("AI Novel feedback persists text-only submissions and audit action", async () => {
  const runtime = await createApplication();
  const session = await loginAiNovel(runtime);

  const response = await runtime.app.handle({
    method: "POST",
    path: "/api/v1/ai_novel/feedback",
    headers: {
      authorization: `Bearer ${session.accessToken}`,
      "x-platform": "ios",
      "x-app-version": "1.0.0",
    },
    body: {
      message: "  The settings page needs a feedback entry.  ",
    },
    ipAddress: "198.51.100.45",
  });

  assert.equal(response.statusCode, 200);
  assert.equal(response.body.data.accepted, true);
  assert.equal(response.body.data.attachmentCount, 0);
  assert.equal(runtime.database.feedbackRecords.length, 1);
  assert.equal(runtime.database.feedbackRecords[0]?.message, "The settings page needs a feedback entry.");
  assert.equal(runtime.database.feedbackRecords[0]?.platform, "ios");
  assert.equal(runtime.database.feedbackRecords[0]?.status, "new");
  assert.ok(runtime.database.auditLogs.some((item) => item.action === "feedback.submit"));
});

test("concurrent feedback submissions cannot exceed the hourly user limit", async () => {
  const runtime = await createApplication();
  const session = await loginAiNovel(runtime);
  const responses = await Promise.all(Array.from({ length: 10 }, (_, index) => runtime.app.handle({
    method: "POST",
    path: "/api/v1/ai_novel/feedback",
    headers: { authorization: `Bearer ${session.accessToken}` },
    body: { message: `Concurrent feedback number ${index} includes enough detail.` },
    ipAddress: "198.51.100.52",
  })));
  assert.equal(responses.filter((response) => response.statusCode === 200).length, 5);
  assert.equal(responses.filter((response) => response.statusCode === 429).length, 5);
  assert.equal(runtime.database.feedbackRecords.length, 5);
});

test("feedback snapshot creates a single claimed task for its user and device", async () => {
  const runtime = await createApplication();
  const session = await loginAiNovel(runtime);
  const response = await runtime.app.handle({
    method: "POST", path: "/api/v1/ai_novel/feedback",
    headers: { authorization: `Bearer ${session.accessToken}`, "x-did": "feedback-device" },
    body: { message: "Feedback that requests a diagnostic snapshot.", includeDiagnosticLogs: true },
  });
  assert.equal(response.statusCode, 200);
  const task = response.body.data.logTask;
  assert.equal(task.taskId, `feedback_log_${response.body.data.id}`);
  assert.equal(task.toTsMs - task.fromTsMs, 24 * 60 * 60 * 1000);
  const stored = await runtime.database.findClientLogUploadTask(task.taskId);
  assert.equal(stored?.userId, session.userId);
  assert.equal(stored?.did, "feedback-device");
  assert.equal(stored?.status, "CLAIMED");
  assert.equal(stored?.claimToken, task.claimToken);
});

test("concurrent retries with one submission key reuse one feedback and one task", async () => {
  const runtime = await createApplication();
  const session = await loginAiNovel(runtime);
  const body = { message: "This feedback is retried with one idempotency key.",
    includeDiagnosticLogs: true, submissionKey: "feedback_retry_key_12345678" };
  const request = () => runtime.app.handle({ method: "POST", path: "/api/v1/ai_novel/feedback",
    headers: { authorization: `Bearer ${session.accessToken}`, "x-did": "device-a" }, body });
  const results = await Promise.all(Array.from({ length: 5 }, request));
  assert.ok(results.every((response) => response.statusCode === 200));
  assert.equal(new Set(results.map((response) => response.body.data.id)).size, 1);
  assert.equal(runtime.database.feedbackRecords.length, 1);
  assert.equal(runtime.database.clientLogUploadTasks.length, 1);
  const changed = await runtime.app.handle({ method: "POST", path: "/api/v1/ai_novel/feedback",
    headers: { authorization: `Bearer ${session.accessToken}`, "x-did": "device-a" },
    body: { ...body, message: "This changed feedback must not reuse the same submission key." } });
  assert.equal(changed.statusCode, 400);
});

test("feedback diagnostics reject oversized metadata", async () => {
  const runtime = await createApplication();
  const session = await loginAiNovel(runtime);
  const response = await runtime.app.handle({ method: "POST", path: "/api/v1/ai_novel/feedback",
    headers: { authorization: `Bearer ${session.accessToken}` },
    body: { message: "This feedback has excessive diagnostic metadata.", metadata: { value: "x".repeat(8192) } },
  });
  assert.equal(response.statusCode, 400);
  assert.equal(runtime.database.feedbackRecords.length, 0);
});

test("AI Novel feedback remains accepted when its post-persistence alert callback throws", async () => {
  const database = new InMemoryDatabase();
  database.insertAppUser({
    id: "feedback_alert_user", appId: "ai_novel", userId: "feedback_alert_user",
    status: "ACTIVE", accountRegion: "CN", joinedAt: new Date().toISOString(),
  });
  const service = new FeedbackService(
    database,
    new PersistentFileStore(tempStorageRoot()),
    () => {
      throw new Error("alert delivery unavailable");
    },
  );
  const result = await service.submit({
    auth: { appId: "ai_novel", userId: "feedback_alert_user" } as never,
    message: "This feedback must persist even if the internal email alert fails.",
    attachments: [],
  });
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(result.accepted, true);
  assert.equal(database.feedbackRecords.length, 1);
});

test("feedback remains accepted when diagnostic task creation fails", async () => {
  const database = new InMemoryDatabase();
  database.insertAppUser({
    id: "feedback_test_user", appId: "ai_novel", userId: "feedback_test_user",
    status: "ACTIVE", accountRegion: "CN", joinedAt: new Date().toISOString(),
  });
  const service = new FeedbackService(database, new PersistentFileStore(tempStorageRoot()), undefined,
    { createFeedbackSnapshot: async () => { throw new Error('diagnostic unavailable'); } } as never);
  const result = await service.submit({
    auth: { appId: 'ai_novel', userId: 'feedback_test_user' } as never,
    message: 'Feedback must be saved when the diagnostic task cannot be created.',
    attachments: [], diagnosticDid: 'test-device',
  });
  assert.equal(result.accepted, true);
  assert.equal(result.logTask, undefined);
  assert.equal(database.feedbackRecords.length, 1);
});

test("AI Novel feedback writes private appRunData attachments and admin can fetch them", async () => {
  const storageRoot = tempStorageRoot();
  const runtime = await createApplication({
    fileStorageRoot: storageRoot,
    adminBasicAuth: {
      username: "admin",
      password: "AdminPass123!",
    },
  });
  const session = await loginAiNovel(runtime);

  const response = await runtime.app.handle({
    method: "POST",
    path: "/api/v1/ai_novel/feedback",
    headers: {
      authorization: `Bearer ${session.accessToken}`,
    },
    body: {
      message: "Screenshot attached with enough detail for support.",
      attachments: [
        {
          fileName: "screen.png",
          mimeType: "image/png",
          contentBase64: samplePngBase64(),
          sizeBytes: samplePngBytes().length,
          width: 1,
          height: 1,
        },
      ],
    },
    ipAddress: "198.51.100.46",
  });

  assert.equal(response.statusCode, 200);
  assert.equal(runtime.database.feedbackAttachments.length, 1);
  const attachment = runtime.database.feedbackAttachments[0];
  assert.ok(attachment);
  assert.match(
    attachment.storagePath,
    /^feedback\/ai_novel\/\d{4}-\d{2}-\d{2}\/feedback_[a-f0-9]+\/fb_att_[a-f0-9]+\.png$/,
  );
  assert.deepEqual(readFileSync(join(storageRoot, attachment.storagePath)), samplePngBytes());

  const anonymousList = await runtime.app.handle({
    method: "GET",
    path: "/api/v1/admin/apps/ai_novel/feedback",
    headers: {},
  });
  assert.equal(anonymousList.statusCode, 401);

  const adminCookie = await loginAdmin(runtime);
  const listResponse = await runtime.app.handle({
    method: "GET",
    path: "/api/v1/admin/apps/ai_novel/feedback",
    headers: {
      cookie: adminCookie,
    },
  });
  assert.equal(listResponse.statusCode, 200);
  assert.equal(listResponse.body.data.items.length, 1);
  assert.equal(listResponse.body.data.items[0].status, "new");
  assert.equal(listResponse.body.data.items[0].attachments[0].mimeType, "image/png");

  const attachmentResponse = await runtime.app.handle({
    method: "GET",
    path: `/api/v1/admin/apps/ai_novel/feedback/${response.body.data.id}/attachments/${attachment.id}`,
    headers: {
      cookie: adminCookie,
    },
  });
  assert.equal(attachmentResponse.statusCode, 200);
  assert.equal(attachmentResponse.body.data.contentBase64, samplePngBase64());
});

test("AI Novel feedback admin can filter and update status", async () => {
  const runtime = await createApplication({
    adminBasicAuth: {
      username: "admin",
      password: "AdminPass123!",
    },
  });
  const session = await loginAiNovel(runtime);

  const first = await runtime.app.handle({
    method: "POST",
    path: "/api/v1/ai_novel/feedback",
    headers: {
      authorization: `Bearer ${session.accessToken}`,
    },
    body: {
      message: "First feedback item needs triage by support.",
    },
    ipAddress: "198.51.100.61",
  });
  const second = await runtime.app.handle({
    method: "POST",
    path: "/api/v1/ai_novel/feedback",
    headers: {
      authorization: `Bearer ${session.accessToken}`,
    },
    body: {
      message: "Second feedback item is ready to move into doing.",
    },
    ipAddress: "198.51.100.62",
  });
  assert.equal(first.statusCode, 200);
  assert.equal(second.statusCode, 200);

  const adminCookie = await loginAdmin(runtime);
  const updateResponse = await runtime.app.handle({
    method: "PATCH",
    path: `/api/v1/admin/apps/ai_novel/feedback/${second.body.data.id}/status`,
    headers: {
      cookie: adminCookie,
    },
    body: {
      status: "doing",
    },
  });
  assert.equal(updateResponse.statusCode, 200);
  assert.equal(updateResponse.body.data.status, "doing");

  const filtered = await runtime.app.handle({
    method: "GET",
    path: "/api/v1/admin/apps/ai_novel/feedback",
    headers: {
      cookie: adminCookie,
    },
    query: {
      status: "doing",
    },
  });
  assert.equal(filtered.statusCode, 200);
  assert.deepEqual(
    filtered.body.data.items.map((item: { id: string }) => item.id),
    [second.body.data.id],
  );

  const invalidStatus = await runtime.app.handle({
    method: "PATCH",
    path: `/api/v1/admin/apps/ai_novel/feedback/${first.body.data.id}/status`,
    headers: {
      cookie: adminCookie,
    },
    body: {
      status: "archived",
    },
  });
  assert.equal(invalidStatus.statusCode, 400);
  assert.equal(invalidStatus.body.code, "REQ_INVALID_BODY");
});

test("AI Novel feedback rejects invalid images, too many images, over-limit text, and rate limit", async () => {
  const runtime = await createApplication();
  const session = await loginAiNovel(runtime);

  const invalidMime = await runtime.app.handle({
    method: "POST",
    path: "/api/v1/ai_novel/feedback",
    headers: {
      authorization: `Bearer ${session.accessToken}`,
    },
    body: {
      message: "Invalid image upload should be rejected.",
      attachments: [{
        fileName: "screen.txt",
        mimeType: "text/plain",
        contentBase64: samplePngBase64(),
        sizeBytes: samplePngBytes().length,
      }],
    },
    ipAddress: "198.51.100.47",
  });
  assert.equal(invalidMime.statusCode, 400);

  const fakeImageBytes = Buffer.from("feedback-image");
  const fakeImage = await runtime.app.handle({
    method: "POST",
    path: "/api/v1/ai_novel/feedback",
    headers: {
      authorization: `Bearer ${session.accessToken}`,
    },
    body: {
      message: "Fake image bytes should be rejected.",
      attachments: [{
        fileName: "screen.png",
        mimeType: "image/png",
        contentBase64: fakeImageBytes.toString("base64"),
        sizeBytes: fakeImageBytes.length,
      }],
    },
    ipAddress: "198.51.100.47",
  });
  assert.equal(fakeImage.statusCode, 400);

  const missingFields = await runtime.app.handle({
    method: "POST",
    path: "/api/v1/ai_novel/feedback",
    headers: {
      authorization: `Bearer ${session.accessToken}`,
    },
    body: {
      message: "Missing required attachment fields.",
      attachments: [{ mimeType: "image/png", contentBase64: samplePngBase64() }],
    },
    ipAddress: "198.51.100.47",
  });
  assert.equal(missingFields.statusCode, 400);

  const tooMany = await runtime.app.handle({
    method: "POST",
    path: "/api/v1/ai_novel/feedback",
    headers: {
      authorization: `Bearer ${session.accessToken}`,
    },
    body: {
      message: "Too many images should be rejected.",
      attachments: Array.from({ length: 6 }, () => ({
        mimeType: "image/png",
        contentBase64: samplePngBase64(),
      })),
    },
    ipAddress: "198.51.100.48",
  });
  assert.equal(tooMany.statusCode, 400);

  const tooLong = await runtime.app.handle({
    method: "POST",
    path: "/api/v1/ai_novel/feedback",
    headers: {
      authorization: `Bearer ${session.accessToken}`,
    },
    body: {
      message: "x".repeat(10_001),
    },
    ipAddress: "198.51.100.49",
  });
  assert.equal(tooLong.statusCode, 400);

  for (let index = 0; index < 5; index += 1) {
    const accepted = await runtime.app.handle({
      method: "POST",
      path: "/api/v1/ai_novel/feedback",
      headers: {
        authorization: `Bearer ${session.accessToken}`,
      },
      body: {
        message: `Rate-limit sample ${index} with enough detail.`,
      },
      ipAddress: "198.51.100.50",
    });
    assert.equal(accepted.statusCode, 200);
  }

  const limited = await runtime.app.handle({
    method: "POST",
    path: "/api/v1/ai_novel/feedback",
    headers: {
      authorization: `Bearer ${session.accessToken}`,
    },
    body: {
      message: "Rate-limit sample 6 with enough detail.",
    },
    ipAddress: "198.51.100.50",
  });
  assert.equal(limited.statusCode, 429);
});
