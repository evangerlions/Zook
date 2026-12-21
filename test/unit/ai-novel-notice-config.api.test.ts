import assert from "node:assert/strict";
import test from "node:test";
import { createApplication } from "../support/create-test-application.ts";

test("publishes versioned bookshelf notices through the existing app config", async () => {
  const credentials = { username: "admin", password: "LocalTestAdmin123!" };
  const runtime = await createApplication({ adminBasicAuth: credentials });
  const session = await runtime.app.handle({
    method: "POST",
    path: "/api/v1/admin/auth/login",
    headers: {},
    body: credentials,
  });
  assert.equal(session.statusCode, 200);
  const adminHeaders = { cookie: session.headers?.["Set-Cookie"] };

  const configPath = "/api/v1/admin/apps/ai_novel/config";
  const current = await runtime.app.handle({ method: "GET", path: configPath, headers: adminHeaders });
  assert.equal(current.statusCode, 200);
  const rawConfig = JSON.parse(current.body.data.rawJson);
  const publicConfig = () => runtime.app.handle({
    method: "GET",
    path: "/api/v1/ai_novel/public/config",
    headers: { host: "preview.example.com:3196" },
  });
  const update = (notice: unknown) => runtime.app.handle({
    method: "PUT",
    path: configPath,
    headers: adminHeaders,
    body: { rawJson: JSON.stringify({ ...rawConfig, notice }) },
  });

  const notice = {
    version: 1,
    text: "A new writing event is open!",
    url: "https://example.com/writing",
    maxDisplays: 2,
  };
  const saved = await update(notice);
  assert.equal(saved.statusCode, 200);
  const published = await publicConfig();
  assert.equal(published.statusCode, 200);
  assert.deepEqual(published.body.data.config.notice, notice);
  assert.equal(published.body.data.noticeHost, "preview.example.com:3196");

  for (const invalid of [
    { ...notice, version: 0 },
    { ...notice, maxDisplays: 1.5 },
    { ...notice, text: " " },
    { ...notice, url: "http://example.com" },
    { ...notice, url: "https://name:secret@example.com" },
    { ...notice, url: "https:////example.com" },
  ]) {
    const rejected = await update(invalid);
    assert.equal(rejected.statusCode, 400, JSON.stringify(rejected.body));
    assert.equal(rejected.body.code, "ADMIN_CONFIG_INVALID_JSON");
  }
  assert.deepEqual((await publicConfig()).body.data.config.notice, notice);

  assert.equal((await update(null)).statusCode, 200);
  assert.equal((await publicConfig()).body.data.config.notice, null);
  const publish = (announcements: unknown) => runtime.app.handle({
    method: "PUT", path: configPath, headers: adminHeaders,
    body: { rawJson: JSON.stringify({ ...rawConfig, notice: null, announcements }) },
  });
  const entry = { version: 1, title: "Release", text: "Available now", publishedAt: "2026-12-19T00:00:00Z" };
  const feed = [entry, { ...entry, version: 2, details: "Details", url: "https://example.com/news" }];
  assert.equal((await publish(feed)).statusCode, 200);
  const withFeed = await publicConfig();
  assert.deepEqual(withFeed.body.data.config.announcements, feed);
  assert.equal(withFeed.body.data.noticeHost, "preview.example.com:3196");
  for (const invalid of [
    [entry, entry], [{ ...entry, version: 0 }], [{ ...entry, title: " " }],
    [{ ...entry, publishedAt: "bad" }], [{ ...entry, url: "https://a:b@example.com" }],
    [{ ...entry, url: "http://example.com" }],
  ]) {
    assert.equal((await publish(invalid)).statusCode, 400);
  }
  assert.deepEqual((await publicConfig()).body.data.config.announcements, feed);
  assert.equal((await publish([])).statusCode, 200);
  const restored = await runtime.app.handle({
    method: "POST",
    path: `${configPath}/revisions/${saved.body.data.revision}/restore`,
    headers: adminHeaders,
    body: {},
  });
  assert.equal(restored.statusCode, 200);
  assert.deepEqual((await publicConfig()).body.data.config.notice, notice);
});

test("keeps generic products' notice fields outside the AINovel schema", async () => {
  const credentials = { username: "admin", password: "LocalTestAdmin123!" };
  const runtime = await createApplication({ adminBasicAuth: credentials });
  const session = await runtime.app.handle({
    method: "POST",
    path: "/api/v1/admin/auth/login",
    headers: {},
    body: credentials,
  });
  const saved = await runtime.app.handle({
    method: "PUT",
    path: "/api/v1/admin/apps/app_a/config",
    headers: { cookie: session.headers?.["Set-Cookie"] },
    body: { rawJson: JSON.stringify({ notice: "Generic app field", announcements: "generic" }) },
  });
  assert.equal(saved.statusCode, 200);
  const config = await runtime.app.handle({
    method: "GET",
    path: "/api/v1/app_a/public/config",
    headers: { host: "preview.example.com" },
  });
  assert.equal(config.statusCode, 200);
  assert.equal(config.body.data.config.notice, "Generic app field");
  assert.equal(config.body.data.noticeHost, undefined);
});
