import test from "node:test";
import assert from "node:assert/strict";
import { createApplication } from "../support/create-test-application.ts";
import { buildDefaultSeed } from "../../src/infrastructure/database/prisma/default-seed.ts";
import { KVManager } from "../../src/infrastructure/kv/kv-manager.ts";
import { ManagedGiteeClient } from "../../src/modules/lighttick/github/managed-gitee.client.ts";
import { ManagedGiteeSettings } from "../../src/modules/lighttick/github/managed-gitee-settings.ts";
import { LearningRouteService } from "../../src/modules/lighttick/learning/learning-route.service.ts";
import { NativeLearningService } from "../../src/modules/lighttick/learning/native-learning.service.ts";

test("a managed archive requires admin authorization, keeps credentials private and archives only the owner's published course", async () => {
  const seed = buildDefaultSeed(undefined, { includeLightTick: true });
  const owner = { appId: "lighttick" as const, userId: "user_alice" };
  for (const userId of [owner.userId, "user_bob"]) {
    seed.appUsers.push({
      id: "repository-" + userId, appId: owner.appId, userId, status: "ACTIVE",
      accountRegion: "UNKNOWN", joinedAt: new Date().toISOString(),
    });
  }
  const app = await createApplication({
    seed, lighttickEnabled: true,
    adminBasicAuth: { username: "archive-admin", password: "synthetic-password" },
  });
  const runtime = app.services.lighttickRuntime!;
  runtime.nativeLearning = new NativeLearningService(runtime.repository, true);

  const keyValue = await KVManager.create();
  const repository = "private_organization/course-backup";
  const token = "SYNTHETIC_MANAGED_GITEE_TOKEN";
  let privateRepo = false;
  let reads = 0;
  let writes = 0;
  let contents = "";
  const client = new ManagedGiteeClient(async (url, init) => {
    const target = new URL(String(url));
    assert.equal(target.host, "gitee.com");
    assert.equal(new Headers(init?.headers).get("authorization"), "Bearer " + token);
    assert.equal(target.searchParams.has("access_token"), false);
    assert.equal(init?.redirect, "error");
    const base = "/api/v5/repos/" + repository;
    if (target.pathname === base) {
      reads++;
      return Response.json({ full_name: repository, private: privateRepo });
    }
    if (target.pathname === base + "/branches/master")
      return Response.json({ name: "master", commit: { sha: "a".repeat(40) } });
    assert.match(target.pathname, /\/contents\/lighttick\/courses\/[a-f0-9]{32}\/[a-f0-9]{64}\.md$/);
    if (init?.method === "POST") {
      writes++;
      const body = JSON.parse(String(init.body));
      assert.equal(body.branch, "master");
      contents = body.content;
      return Response.json({ commit: { sha: "b".repeat(40) } }, { status: 201 });
    }
    assert.equal(target.searchParams.get("ref"), "master");
    return contents ? Response.json({ type: "file", encoding: "base64", content: contents }) : new Response(null, { status: 404 });
  });
  runtime.managedRepository = new ManagedGiteeSettings(keyValue, client);

  const adminPath = "/api/v1/admin/apps/lighttick/managed-repository";
  let cookie: string | undefined;
  const admin = (path = adminPath, method = "GET", body?: unknown, key = "managed-archive-original") => app.app.handle({
    path, method, body, headers: { "idempotency-key": key }, cookies: cookie ? { adminSession: cookie } : {},
    requestId: "managed-archive-request",
  });
  assert.equal((await admin()).statusCode, 401);
  const login = await admin("/api/v1/admin/auth/login", "POST", { username: "archive-admin", password: "synthetic-password" });
  assert.equal(login.statusCode, 200);
  cookie = decodeURIComponent(login.headers!["Set-Cookie"].match(/adminSession=([^;]+)/)![1]);
  const body = { base_revision: 0, repository, branch: "master", token };
  assert.equal((await admin(adminPath, "PUT", body)).statusCode, 403);
  const operation = "lighttick.managed_repository.write";
  assert.equal((await admin("/api/v1/admin/sensitive-operations/request-code", "POST", { operation })).statusCode, 200);
  assert.equal((await admin("/api/v1/admin/sensitive-operations/verify", "POST", { operation, code: "199510" })).statusCode, 200);
  assert.equal((await admin(adminPath, "PUT", body)).statusCode, 422, "a public repository must be refused");
  privateRepo = true;
  const saved = await admin(adminPath, "PUT", body);
  assert.equal(saved.statusCode, 200, JSON.stringify(saved.body));
  assert.equal(saved.headers?.["Cache-Control"], "no-store");
  assert.deepEqual((await admin(adminPath, "PUT", body)).body, saved.body);
  assert.equal(reads, 2, "an accepted retry must reuse the receipt");
  assert.equal((await admin(adminPath, "PUT", { ...body, branch: "other" })).statusCode, 409);
  assert.ok(!JSON.stringify(saved).includes(token));
  const encryptedConfig = await keyValue.getString("lighttick-managed-content-repository", "gitee");
  assert.ok(encryptedConfig?.includes("ciphertextBase64"));
  assert.ok(!encryptedConfig.includes(token));
  assert.ok(!JSON.stringify(app.database.auditLogs).includes(token));

  const path = "/api/v1/lighttick/account/github";
  const account = (suffix = "", method = "GET", body?: unknown, userId = owner.userId) => app.app.handle({
    path: path + suffix, method, body,
    headers: { authorization: "Bearer " + app.services.tokenService.issueAccessToken(userId, owner.appId), "x-app-id": owner.appId },
  });
  const summary = await account();
  assert.equal(summary.statusCode, 200);
  assert.deepEqual((summary.body as any).data.managed_repository, { provider: "gitee", configured: true, revision: 1 });
  assert.ok(!JSON.stringify(summary).includes(repository));
  assert.ok(!JSON.stringify(summary).includes(token));

  const routes = new LearningRouteService(runtime.nativeLearning);
  const id = "plan-managed-repo-course";
  await routes.save(owner, id, {
    base_revision: 0,
    brief: { title: "课程标题", goal: "课程目标", level: "入门", minutes: 20, pacing: "self_paced", lesson_count: 2 },
    document: {
      prerequisites: "无", stages: [{ title: "入门", goal: "课程目标" }],
      lessons: [
        { number: 1, topic: "第一课", goal: "掌握示例", exercise: "练习", assessment: "自测", minutes: 20, stage: 1, kind: "lesson", requires: [] },
        { number: 2, topic: "复习", goal: "核对掌握情况", exercise: "复述", assessment: "自测", minutes: 20, stage: 1, kind: "review", requires: [1] },
      ],
    },
  }, "managed-course-save");
  await routes.publish(owner, id, { base_revision: 1 }, "managed-course-publish");
  const published = await routes.publishLesson(owner, id, 1, {
    base_revision: 2, lesson_id: "lesson-managed-course-1", base_lesson_revision: 0, content: "# 已发布正文",
  }, "managed-course-lesson");
  const archive = "/managed-course-archives/" + id;
  const request = { route_revision: published.route_revision, repository_revision: 1, consent: true };
  assert.equal((await account(archive, "POST", { ...request, consent: false })).statusCode, 422);
  assert.equal((await account(archive, "POST", request, "user_bob")).statusCode, 404);
  assert.equal(writes, 0);
  const archived = await account(archive, "POST", request);
  assert.equal(archived.statusCode, 200, JSON.stringify(archived.body));
  assert.deepEqual((archived.body as any).data, { archived: true });
  assert.match(Buffer.from(contents, "base64").toString(), /已发布正文/);
  assert.equal((await account(archive, "POST", request)).statusCode, 200);
  assert.equal(writes, 1, "accepted identical content should not create another commit");

  const disabled = await admin(adminPath, "PUT", { base_revision: 1, repository: null, branch: null, token: null }, "managed-remove-repository");
  assert.equal(disabled.statusCode, 200);
  assert.equal((await account(archive, "POST", request)).statusCode, 409);
});
