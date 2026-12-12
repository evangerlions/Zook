import test from "node:test";
import assert from "node:assert/strict";
import { createApplication } from "../support/create-test-application.ts";
import { buildDefaultSeed } from "../../src/infrastructure/database/prisma/default-seed.ts";
import { KVManager } from "../../src/infrastructure/kv/kv-manager.ts";
import { ManagedRepositoryClient } from "../../src/modules/lighttick/github/managed-repository.client.ts";
import { ManagedRepositorySettings } from "../../src/modules/lighttick/github/managed-repository-settings.ts";
import { LearningRouteService } from "../../src/modules/lighttick/learning/learning-route.service.ts";
import { ManagedContentArchive, repositoryDestination } from "../../src/modules/lighttick/github/managed-content-archive.ts";
import { GitHubKeyResolver } from "../../src/modules/lighttick/github/github.crypto.ts";
import { AesGcmPayloadCryptoService } from "../../src/services/aes-gcm-payload-crypto.service.ts";
import { routeFixture } from "../support/learning-route-fixture.ts";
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
  const client = new ManagedRepositoryClient(async (url, init) => {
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
    assert.match(target.pathname, /\/contents\/lighttick\/content\/[a-f0-9-]{36}\.json$/);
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
  runtime.managedRepository = new ManagedRepositorySettings(keyValue, client);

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
  assert.deepEqual((summary.body as any).data.managed_repository, { provider: "gitee", automatic: true, configured: true, revision: 1 });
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
  const snapshot = Buffer.from(contents, "base64").toString();
  assert.equal(JSON.parse(snapshot).encrypted, true);
  assert.ok(!snapshot.includes("已发布正文"));
  assert.equal((await account(archive, "POST", request)).statusCode, 200);
  assert.equal(writes, 1, "accepted identical content should not create another commit");

  const disabled = await admin(adminPath, "PUT", { base_revision: 1, repository: null, branch: null, token: null }, "managed-remove-repository");
  assert.equal(disabled.statusCode, 200);
  assert.equal((await account(archive, "POST", request)).statusCode, 409);
});

test("admins can stage a GitHub default while LightTick is disabled", async () => {
  const app = await createApplication({
    lighttickEnabled: false, adminBasicAuth: { username: "archive-admin", password: "synthetic-password" },
  });
  const kv = await KVManager.create();
  const keys = new GitHubKeyResolver(kv);
  const crypto = new AesGcmPayloadCryptoService(keys);
  const repository = "org/default-courses";
  const branch = "main";
  const token = "SYNTHETIC_ADMIN_ARCHIVE_TOKEN";
  const scope = "lighttick-managed-content-repository";
  const legacySummary = { revision: 1, repository, branch, configured: true, updated_at: new Date().toISOString() };
  const legacySecret = await crypto.encryptJsonEnvelope(
    Buffer.from(JSON.stringify({ repository, branch, token, revision: 1, purpose: scope })), await keys.ensure(),
  );
  await kv.setString(scope, "gitee", JSON.stringify({ summary: legacySummary, secret: legacySecret, receipts: [] }));
  const managed = new ManagedRepositorySettings(kv, new ManagedRepositoryClient(async (url, init) => {
    assert.equal(new URL(String(url)).hostname, "api.github.com");
    assert.equal(new Headers(init?.headers).get("authorization"), "Bearer " + token);
    return new URL(String(url)).pathname.includes("/branches/")
      ? Response.json({ name: branch, commit: { sha: "a".repeat(40) } })
      : Response.json({ private: true, full_name: repository });
  }));
  app.services.lighttickRuntime!.managedRepository = managed;
  assert.equal((await managed.target(1)).provider, "gitee");
  const path = "/api/v1/admin/apps/lighttick/managed-repository";
  const request = (requestPath: string, method: string, body?: unknown, cookie?: string) => app.app.handle({
    path: requestPath, method, body, headers: { "idempotency-key": "managed-disabled-stage" }, cookies: cookie ? { adminSession: cookie } : {},
    requestId: "managed-disabled",
  });
  const login = await request("/api/v1/admin/auth/login", "POST", { username: "archive-admin", password: "synthetic-password" });
  assert.equal(login.statusCode, 200);
  const cookie = decodeURIComponent(login.headers!["Set-Cookie"].match(/adminSession=([^;]+)/)![1]);
  const result = await request(path, "GET", undefined, cookie);
  assert.equal(result.statusCode, 200, JSON.stringify(result.body));
  assert.equal((result.body as any).data.provider, "gitee");
  const operation = "lighttick.managed_repository.write";
  assert.equal((await request("/api/v1/admin/sensitive-operations/request-code", "POST", { operation }, cookie)).statusCode, 200);
  assert.equal((await request("/api/v1/admin/sensitive-operations/verify", "POST", { operation, code: "199510" }, cookie)).statusCode, 200);
  const body = { base_revision: 1, provider: "github", repository, branch, token: null };
  assert.equal((await request(path, "PUT", body, cookie)).statusCode, 422, "a Gitee token must not be sent to GitHub");
  const saved = await request(path, "PUT", { ...body, token }, cookie);
  assert.equal(saved.statusCode, 200, JSON.stringify(saved.body));
  assert.equal((saved.body as any).data.provider, "github");
  assert.ok(!JSON.stringify(saved).includes(token));
});

test("course and lesson publication atomically queue encrypted GitHub copies with retry and account isolation", async () => {
  const app = await createApplication({ lighttickEnabled: true });
  const repository = app.services.lighttickRuntime!.repository;
  const native = new NativeLearningService(repository, true);
  const kv = await KVManager.create();
  const owner = { appId: "lighttick" as const, userId: "managed-owner" };
  const other = { ...owner, userId: "managed-other" };
  const personal = { ...owner, userId: "managed-personal" };
  const repo = "org/managed-content";
  const token = "SYNTHETIC_GITHUB_TOKEN";
  const files = new Map<string, string>();
  let now = new Date().getTime();
  let failOnce = true;
  const client = new ManagedRepositoryClient(async (url, init) => {
    const target = new URL(String(url));
    assert.equal(target.host, "api.github.com");
    assert.equal(new Headers(init?.headers).get("authorization"), "Bearer " + token);
    assert.equal(init?.redirect, "error");
    if (target.pathname === "/repos/" + repo)
      return Response.json({ full_name: repo, private: true, visibility: "private" });
    if (target.pathname === "/repos/" + repo + "/branches/main")
      return Response.json({ name: "main", commit: { sha: "1".repeat(40) } });
    assert.match(target.pathname, /\/contents\/lighttick\/content\/[a-f0-9-]{36}\.json$/);
    if (init?.method === "GET") {
      assert.equal(new Headers(init.headers).get("Accept"), "application/vnd.github.raw+json");
      return new Response(files.get(target.pathname) ?? null, { status: files.has(target.pathname) ? 200 : 404 });
    }
    assert.equal(init?.method, "PUT");
    if (failOnce) {
      failOnce = false;
      return new Response(null, { status: 503 });
    }
    const submitted = JSON.parse(String(init.body));
    assert.equal(submitted.branch, "main");
    const file = Buffer.from(submitted.content, "base64").toString();
    assert.equal(JSON.parse(file).encrypted, true);
    assert.doesNotMatch(file, /managed-owner|managed-other|加密课节正文/);
    files.set(target.pathname, file);
    return Response.json({ commit: { sha: "2".repeat(40) } }, { status: 201 });
  });
  const settings = new ManagedRepositorySettings(kv, client, () => new Date(now));
  const configured = await settings.update({ base_revision: 0, provider: "github", repository: repo, branch: "main", token },
    "managed-github-test-key", async () => {});
  assert.equal(configured.provider, "github");
  await repository.github.save(personal, {
    mode: "custom", revision: 1, repository: repo, branch: "main", secret: null, updated_at: null,
  }, 0);
  const archive = new ManagedContentArchive(repository, settings, async () => {}, () => new Date(now));
  native.managedPublication = archive.enqueue.bind(archive);
  const routes = new LearningRouteService(native);
  const id = "plan-managed-automatic";
  for (const account of [owner, other, personal]) {
    await routes.save(account, id, { base_revision: 0, ...routeFixture() }, "managed-automatic-save");
    await routes.publish(account, id, { base_revision: 1 }, "managed-automatic-publish");
  }
  const lesson = { base_revision: 2, base_lesson_revision: 0, lesson_id: "lesson-managed-automatic", content: "加密课节正文" };
  const insert = repository.learningRoutes.insertRouteLessonLink.bind(repository.learningRoutes);
  repository.learningRoutes.insertRouteLessonLink = async () => { throw Error("rollback before course link"); };
  await assert.rejects(routes.publishLesson(owner, id, 1, lesson, "managed-automatic-lesson"), /rollback before course link/);
  repository.learningRoutes.insertRouteLessonLink = insert;
  await routes.publishLesson(owner, id, 1, lesson, "managed-automatic-lesson");
  await routes.publishLesson(owner, id, 1, lesson, "managed-automatic-lesson");
  assert.equal(files.size, 0, "publication should not wait on the provider");

  // Deleting another owner removes their pending archive without touching this owner's files.
  await repository.deleteOwnerData(other);
  assert.equal(await archive.runBatch(), 1);
  assert.equal(files.size, 1);
  now += 60_000;
  assert.equal(await archive.runBatch(), 1);
  assert.equal(files.size, 2);
  assert.equal(await archive.runBatch(), 0);

  // Verify the files can be decrypted only with their owner's wrapped archive key.
  const restore = new AesGcmPayloadCryptoService(new GitHubKeyResolver(kv));
  const outbox = repository as unknown as { managedArchiveRows: Map<string, import("../../src/modules/lighttick/github/managed-content-archive.ts").ArchiveEntry> };
  const entries = [...outbox.managedArchiveRows.values()];
  assert.equal(entries.length, 2);
  assert.equal(entries.every(entry => entry.userId === owner.userId && entry.payload === null && entry.destination === repositoryDestination(configured)), true);
  const decoded = [];
  for (const entry of entries) {
    const wrapped = await restore.decryptJsonEnvelope({ ...entry.key });
    const { id: keyId, key } = JSON.parse(wrapped.plaintext.toString());
    assert.equal(keyId, entry.id);
    const decrypt = new AesGcmPayloadCryptoService({ resolveKey: id => id === entry.id ? Buffer.from(key, "base64") : undefined });
    const file = [...files].find(([path]) => path.endsWith("/" + entry.id + ".json"))?.[1];
    assert.ok(file);
    decoded.push(JSON.parse((await decrypt.decryptJsonEnvelope(JSON.parse(file))).plaintext.toString()));
  }
  assert.equal(decoded.find(value => value.kind === "lesson").body.content, lesson.content);
  assert.equal(decoded.find(value => value.kind === "course").body.version, 1);
  await repository.deleteOwnerData(owner);
  assert.equal(outbox.managedArchiveRows.size, 0);
});
