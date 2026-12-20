import assert from "node:assert/strict";
import test from "node:test";
import { createApplication } from "../support/create-test-application.ts";
import { usesScopedRequestTransactions } from "../../src/app/scoped-request-transactions.ts";

test("sync is authenticated, opt-in, tenant scoped and cannot accept a spoofed uid", async (t) => {
  const runtime = await createApplication();
  const { services, app, database } = runtime;
  const path = "/api/v1/ai_novel/sync/status";
  const request = {
    method: "POST" as const,
    path,
    headers: {},
    body: { uid: "spoof" },
  };
  assert.equal(usesScopedRequestTransactions(request), true);
  assert.equal((await app.handle(request)).statusCode, 401);
  await services.appRegistryService.ensureMembership("ai_novel", "user_alice");
  const token = services.tokenService.issueAccessToken(
    "user_alice",
    "ai_novel",
  );
  const signed = {
    ...request,
    headers: {
      Authorization: "Bearer " + token,
      "X-App-Id": "ai_novel",
      "X-App-Region": "CN",
    },
  };
  const disabled = await app.handle(signed);
  assert.equal(disabled.statusCode, 200);
  assert.equal((disabled.body as any).data.status, "DISABLED");
  const find = database.findAppConfig.bind(database);
  t.mock.method(database, "findAppConfig", (appId: string, key: string) =>
    key === "ai_novel.cloud_sync"
      ? { configValue: '{"enabled":true}' }
      : find(appId, key),
  );
  let owner = "";
  t.mock.method(database, "cloudSync", (value: string) => {
    owner = value;
    return { status: "ok" };
  });
  assert.equal((await app.handle(signed)).statusCode, 200);
  assert.equal(owner, JSON.stringify(["CN", "user_alice"]));
});

test("only admins can change the versioned cloud quotas", async () => {
  const credentials = { username: "admin", password: "AdminPass123!" };
  const { app, database } = await createApplication({
    adminBasicAuth: credentials,
  });
  const path = "/api/v1/admin/apps/ai_novel/cloud-sync";
  assert.equal(
    (await app.handle({ method: "GET", path, headers: {} })).statusCode,
    401,
  );
  const login = await app.handle({
    method: "POST",
    path: "/api/v1/admin/auth/login",
    headers: {},
    body: credentials,
  });
  const headers = { cookie: login.headers?.["Set-Cookie"] as string };
  const put = (free: number) =>
    app.handle({
      method: "PUT",
      path,
      headers,
      body: { enabled: true, maxBooks: { free, plus: 5, pro: 20, max: 200 } },
    });
  assert.equal((await put(-1)).statusCode, 400);
  assert.equal((await put(2)).statusCode, 200);
  const result = await app.handle({ method: "GET", path, headers });
  assert.equal((result.body as any).data.maxBooks.free, 2);
  assert.equal(
    JSON.parse(
      (await database.findAppConfig("ai_novel", "ai_novel.cloud_sync"))!
        .configValue,
    ).maxBooks.free,
    2,
  );
});

test("upgrade requires a higher catalog tier that can fit the synced books", async (t) => {
  const { services, app, database } = await createApplication();
  await services.appRegistryService.ensureMembership("ai_novel", "user_alice");
  const token = services.tokenService.issueAccessToken(
    "user_alice",
    "ai_novel",
  );
  const find = database.findAppConfig.bind(database);
  let tier = "free",
    count = 1;
  const maxBooks = { free: 1, plus: 2, pro: 5, max: 200 };
  t.mock.method(database, "findAppConfig", (appId: string, key: string) =>
    key === "ai_novel.cloud_sync"
      ? { configValue: JSON.stringify({ enabled: true, maxBooks }) }
      : find(appId, key),
  );
  t.mock.method(services.aiNovelBillingService, "getMembership", async () => ({
    active: tier !== "free",
    tier,
  }));
  t.mock.method(database, "cloudSync", () => ({
    status: "ok",
    bookCount: count,
  }));
  async function check(plan: string, books: number, expected: boolean) {
    tier = plan;
    count = books;
    const result = await app.handle({
      method: "POST",
      path: "/api/v1/ai_novel/sync/status",
      body: {},
      headers: {
        Authorization: "Bearer " + token,
        "X-App-Id": "ai_novel",
        "X-App-Region": "CN",
      },
    });
    assert.equal(result.statusCode, 200);
    assert.equal((result.body as any).data.canUpgrade, expected);
  }
  await check("free", 1, true);
  await check("plus", 2, true);
  await check("plus", 5, true);
  await check("free", 6, false);
  await check("pro", 5, false);
  maxBooks.pro = 2;
  await check("plus", 2, false);
});
