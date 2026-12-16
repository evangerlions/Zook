import { parseInvitationConfig } from "../../src/modules/ai-novel/invitations/invitation-config.ts";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setTimeout } from "node:timers/promises";
import { test } from "node:test";
import { createApplication } from "../../src/app.module.ts";
import { InMemoryKVBackend } from "../../src/infrastructure/kv/kv-manager.ts";

const databaseUrl = process.env.AINOVEL_INVITATIONS_TEST_DATABASE_URL;
const endpoint = "/api/v1/ai_novel/invitations";

test("invitation APIs, concurrent redemptions and one-time chapter milestones", { skip: !databaseUrl }, async () => {
  const adminBasicAuth = { username: "admin", password: "AdminPass123!" };
  const runtime = await createApplication({adminBasicAuth,
    databaseUrl, migrationDatabaseUrl: databaseUrl, kvBackend: new InMemoryKVBackend(), queueBackend: "memory",
    appEnvironment: "local",
    llmProviders: {
      bailian: {
        async complete({ model }) {
          return {
            provider: model.provider, modelKey: model.modelKey, providerModel: model.providerModel,
            text: "The lantern went dark.", finishReason: "stop", providerRequestId: randomUUID(),
            usage: { promptTokens: 30, completionTokens: 5, totalTokens: 35 },
          };
        },
        async *stream() {
          yield { type: "content_delta", text: "The lantern went dark." };
          yield { type: "usage", usage: { promptTokens: 30, completionTokens: 5, totalTokens: 35 } };
          yield { type: "done", finishReason: "stop" };
        },
      },
    },
  });
  try {
    async function participant(
      joinedAt = new Date().toISOString(), accountRegion: "CN" | "GLOBAL" = "GLOBAL",
    ) {
      const id = randomUUID();
      await runtime.database.insertUser({ id, passwordHash: "unused", passwordAlgo: "test", status: "ACTIVE", createdAt: joinedAt });
      await runtime.database.insertAppUser({
        id: randomUUID(), appId: "ai_novel", userId: id, status: "ACTIVE", accountRegion, joinedAt,
      });
      const { accessToken } = await runtime.services.authService.issueSession(id, "ai_novel");
      return { id, accessToken };
    }

    async function bind(actor: Awaited<ReturnType<typeof participant>>, kind: "email" | "phone", subject: string) {
      await runtime.database.authIdentityStore.saveBinding({
        appId: "ai_novel", userId: actor.id, kind, subject, status: "bound",
      });
    }

    async function request(actor: Awaited<ReturnType<typeof participant>>, method: "GET" | "POST", path = "", body?: object, locale = "en-US") {
      return runtime.app.handle({
        method, path: endpoint + path, body,
        headers: { authorization: `Bearer ${actor.accessToken}`, "x-app-id": "ai_novel", "x-app-locale": locale },
      });
    }

    await runtime.services.commonLlmConfigService.updateConfig({
      enabled: true, defaultModelKey: "qwen3.6-plus",
      providers: [{ key: "bailian", label: "Test provider", enabled: true,
        baseUrl: "https://example.test", apiKey: "test-only", timeoutMs: 2000 }],
      models: [{ key: "qwen3.6-plus", label: "Test model", kind: "chat", strategy: "fixed",
        routes: [{ provider: "bailian", providerModel: "qwen3.6-plus", enabled: true, weight: 100 }] }],
    });
    const inviter = await participant("2020-01-01T00:00:00Z");
    const invitees = await Promise.all([participant(), participant(), participant(undefined, "CN")]);
    const cooldownTester = await participant();
    assert.deepEqual((await request(inviter, "GET")).body.data, { enabled: false });
    const campaign = { enabled: true, eligibleFrom: "2026-01-01T00:00:00Z", redeemCooldownSeconds: 1 };
    const configure = (milestones?: { tasks: number; points: number }[]) =>
      runtime.services.appConfigService.setValue("ai_novel", "admin.delivery_config",
        JSON.stringify({ invitations: { ...campaign, milestones } }));
    await configure();
    await bind(inviter, "email", "inviter@example.test");
    await bind(invitees[1], "email", "friend-two@example.test");
    await bind(invitees[2], "email", "friend-cn@example.test");
    await bind(cooldownTester, "email", "cooldown@example.test");
    const status = (await request(inviter, "GET")).body.data as { code: string; canRedeem: boolean };
    assert.equal(status.canRedeem, false);
    assert.match(status.code, /^[0-9]{6}$/);
    const code = status.code;

    await bind(invitees[0], "phone", "+12025550111");
    for (const [actor, requiredBinding] of [[invitees[0], "email"], [invitees[2], "phone"]] as const) {
      const info = (await request(actor, "GET")).body.data as Record<string, unknown>;
      assert.equal(info.requiredBinding, requiredBinding);
      assert.equal(info.code, null);
      assert.equal(info.canRedeem, false);
      assert.equal(info.showSignupPrompt, true);
      const denied = await request(actor, "POST", "/redeem", { code });
      assert.equal(denied.statusCode, 403);
      assert.equal(denied.body.code, "INVITATION_BINDING_REQUIRED");
    }
    await bind(invitees[0], "email", "friend-one@example.test");
    await bind(invitees[2], "phone", "+8613812345678");
    for (const actor of invitees) {
      const info = (await request(actor, "GET")).body.data as Record<string, unknown>;
      assert.equal(info.requiredBinding, null);
      assert.equal(info.canRedeem, true);
      assert.match(String(info.code), /^[0-9]{6}$/);
    }
    await request(invitees[0], "POST", "/dismiss");
    assert.equal(((await request(invitees[0], "GET")).body.data as { showSignupPrompt: boolean }).showSignupPrompt, false);
    assert.equal((await request(cooldownTester, "POST", "/redeem", { code: "OOOOOO" })).statusCode, 400);
    const cooldown = await request(cooldownTester, "POST", "/redeem", { code });
    assert.equal(cooldown.statusCode, 429);
    assert.equal(cooldown.body.code, "INVITATION_COOLDOWN");
    assert.deepEqual(cooldown.body.data, { retryAfterSeconds: 1 });
    assert.equal(cooldown.headers?.["Retry-After"], "1");
    assert.equal((await request(inviter, "POST", "/redeem", { code })).statusCode, 400);

    const requests = [...invitees, invitees[0]].map(actor => request(actor, "POST", "/redeem", { code }));
    const responses = await Promise.all(requests);
    assert.deepEqual(responses.map(response => response.statusCode).sort(), [200, 200, 200, 429]);
    await setTimeout(1100);
    const replay = await request(invitees[0], "POST", "/redeem", { code });
    for (const response of [...responses.filter(response => response.statusCode === 200), replay]) {
      assert.equal(response.statusCode, 200);
      const receipt = response.body.data as Record<string, unknown>;
      assert.equal(receipt.redeemedNewUserPoints, 200);
      assert.equal(receipt.redeemedInviterPoints, 200);
      assert.equal(receipt.rewardType, "credits");
      assert.equal(receipt.rewardText, "200 writing points added");
      assert.equal(receipt.inviterRewardText, "Your friend also received 200 points.");
    }

    const service = runtime.services.aiNovelLlmService.invitations!;
    const startedAt = new Date();
    await service.recordChapterSuccess("write_turn", invitees[0].id, startedAt);
    await service.recordChapterSuccess("chapter_draft", invitees[0].id, new Date(0));
    await service.recordChapterSuccess("chapter_draft", invitees[0].id, startedAt, AbortSignal.abort());
    const beforeChapter = await service.status(inviter.id);
    assert.equal(beforeChapter.enabled && beforeChapter.completedTasks, 3);
    const chapterRequest = {
      scene_key: "chapter_draft",
      context: { targetChapter: { chapterId: 0, chapterIndex: 1 }, brief: "A dark harbor" },
      messages: [{ role: "user", content: "Write the assigned chapter." }],
    };
    const llm = runtime.services.aiNovelLlmService;
    async function generate(actor: Awaited<ReturnType<typeof participant>>) {
      const events = [];
      for await (const event of llm.createChatCompletionStream(chapterRequest, {
        userId: actor.id, requestId: randomUUID(), accountRegion: "GLOBAL",
      })) events.push(event.type);
      assert.ok(events.includes("content_delta"));
      assert.equal(events.at(-1), "done");
    }
    await Promise.all([generate(invitees[0]), generate(invitees[1])]);
    await generate(invitees[0]);
    const final = await service.status(inviter.id);
    assert.equal(final.enabled, true);
    if (!final.enabled) return;
    assert.equal(final.completedTasks, 5);
    assert.equal(final.earnedPoints, 1900);
    assert.deepEqual(final.milestones, [
      { tasks: 5, points: 500, earned: true },
      { tasks: 10, points: 1000, earned: false },
      { tasks: 20, points: 3000, earned: false },
      { tasks: 30, points: 5000, earned: false },
      { tasks: 50, points: 15000, earned: false },
      { tasks: 100, points: 50000, earned: false },
    ]);
    assert.equal((await runtime.services.aiNovelLlmService.creditsFlow.credits.balance(inviter.id)).giftPoints, 1900);
    assert.equal((await runtime.services.aiNovelLlmService.creditsFlow.credits.balance(invitees[0].id)).giftPoints, 200);
    // Repricing a tier must not change an award already paid to this inviter.
    await configure([{ tasks: 5, points: 800 }, { tasks: 10, points: 1500 }]);
    const refreshed = (await request(inviter, "GET")).body.data;
    assert.deepEqual(refreshed.milestones, [
      { tasks: 5, points: 500, earned: true },
      { tasks: 10, points: 1500, earned: false },
    ]);
    assert.equal(refreshed.earnedPoints, 1900);
    assert.equal((await request(invitees[0], "GET")).body.data.milestones[0].points, 800);
    await configure();
    const root = "/api/v1/admin/apps/ai_novel/invitations";
    const admin = async (method: "GET" | "POST", suffix = "", body?: object, query?: Record<string,string>) =>
      runtime.app.handle({ method, path: root + suffix, headers: {cookie: login.headers!["Set-Cookie"]!}, body, query });
    const login = await runtime.app.handle({method:"POST",path:"/api/v1/admin/auth/login",headers:{},body:adminBasicAuth});
    assert.equal(login.statusCode, 200);
    for (const [method, suffix] of [["GET",""],["POST","/promotions"],["POST","/promotions/revoke"]] as const) {
      assert.equal((await runtime.app.handle({method,path:root+suffix,headers:{}})).statusCode,401);
    }
    const stats = await admin("GET","",undefined,{type:"friend",search:code});
    assert.equal(stats.statusCode,200);
    assert.equal(stats.body.data.items[0].uses,3);
    assert.equal(stats.body.data.summary.qualified,2);
    assert.equal((await admin("POST","/promotions",{points:0,maxUses:2})).statusCode,400);
    assert.equal((await admin("POST","/promotions",{points:25,maxUses:0})).statusCode,400);
    const make = async (maxUses: number) => {
      const response = await admin("POST","/promotions",{points:37,maxUses,note:"launch"});
      assert.equal(response.statusCode,200);
      assert.match(response.body.data.code, /^(?=.*[A-Z])[A-Z0-9]{6}$/);
      return response.body.data.code as string;
    };
    const member = async (age: number) => {
      const actor = await participant(new Date(Date.now()-age).toISOString());
      await bind(actor,"email",actor.id+"@example.test");
      return actor;
    };
    const week = 7*86400_000;
    const [expired, young, a,b,c] = await Promise.all([member(week),member(week-60000),member(0),member(0),member(0)]);
    const oldInfo = (await request(expired,"GET")).body.data;
    assert.equal(oldInfo.showSignupPrompt,false);
    assert.equal(oldInfo.canRedeem,false);
    assert.equal(oldInfo.canRedeemPromotion,true);
    assert.equal((await request(expired,"POST","/redeem",{code})).body.code,"INVITATION_EXPIRED");
    assert.equal((await request(young,"POST","/redeem",{code})).statusCode,200);
    const promo = await make(4);
    const last = await make(1);
    const race = await Promise.all([a,b].map(actor=>request(actor,"POST","/redeem",{code:last})));
    assert.deepEqual(race.map(r=>r.statusCode).sort(),[200,400]);
    assert.equal((await admin("POST","/promotions/revoke",{code:last})).statusCode,409);
    assert.equal((await admin("POST","/promotions/revoke",{code})).statusCode,409);
    await setTimeout(1100);
    for (const actor of [expired,young]) {
      const outcome = await request(actor,"POST","/redeem",{code:promo.toLowerCase()}, "zh-CN");
      assert.equal(outcome.statusCode,200);
      assert.equal(outcome.body.data.promotionPoints,37);
      assert.equal(outcome.body.data.rewardText, "已获得 37 创作点");
      assert.equal(outcome.body.data.rewardType, "credits");
      assert.equal(outcome.body.data.inviterRewardText, undefined);
    }
    const store = runtime.database.aiNovelInvitationStore!;
    const same = await Promise.allSettled([1,2].map(()=>store.redeem("production",a.id,promo,parseInvitationConfig())));
    assert.equal(same.filter(result=>result.status==="fulfilled").length,1);
    await service.status(a.id);
    const report = await admin("GET","",undefined,{type:"promotion",search:promo});
    assert.equal(report.body.data.summary.uses,3);
    assert.equal(report.body.data.summary.remaining,1);
    assert.equal((await store.report("sandbox",{type:"promotion",search:promo,offset:0})).summary.total,0);
    assert.equal((await admin("POST","/promotions/revoke",{code:promo})).statusCode,200);
    assert.equal((await request(c,"POST","/redeem",{code:promo})).statusCode,400);
    const balance = async (id:string) => (await runtime.services.aiNovelLlmService.creditsFlow.credits.balance(id)).giftPoints;
    assert.equal(await balance(expired.id),37);
    assert.equal(await balance(young.id),237);
    const history = await request(young, "GET", "/history");
    assert.equal(history.statusCode, 200);
    assert.equal(history.body.data.items[0].rewardText, "Writing Credits +37");
    assert.equal(history.body.data.items[0].rewardType, "credits");
    for (const [locale, label] of [["zh-CN", "创作点"], ["zh-HK", "創作點"]]) {
      const localized = await request(young, "GET", "/history", undefined, locale);
      assert.deepEqual(localized.body.data.items.map(item => item.rewardText), [label + "+37", label + "+200"]);
    }
    assert.equal(history.headers?.["Cache-Control"], "no-store");
    assert.deepEqual(history.body.data.items.map(({code, points}) => [code, points]), [[promo,37],[code,200]]);
    assert.ok(Date.parse(history.body.data.items[0].redeemedAt) >= Date.parse(history.body.data.items[1].redeemedAt));
    assert.deepEqual((await request(c,"GET","/history")).body.data.items, []);
    assert.deepEqual(await store.history("sandbox",young.id), []);
    assert.equal((await runtime.app.handle({method:"GET",path:endpoint+"/history",headers:{}})).statusCode,401);
    assert.equal((await balance(a.id))+(await balance(b.id)),74);
    const other = await make(2);
    await setTimeout(1100);
    assert.equal((await request(expired,"POST","/redeem",{code:other})).statusCode,200);
    assert.equal(await balance(expired.id),74);
    const available = { type: "promotion", availableOnly: "true" };
    const filtered = await admin("GET", "", undefined, available);
    assert.deepEqual(filtered.body.data.items.map((row: { code: string }) => row.code), [other]);
    assert.equal(filtered.body.data.summary.remaining, 1);
    assert.equal(filtered.body.data.summary.total, 1);
    const excluded = await admin("GET", "", undefined, { ...available, search: promo });
    assert.equal(excluded.body.data.summary.total, 0);
    const allCodes = await admin("GET", "", undefined, { type: "promotion" });
    assert.equal(allCodes.body.data.summary.total, 3);
    const unused = await make(5);
    const matching = await admin("GET", "", undefined, { ...available, search: unused.toLowerCase() });
    assert.equal(matching.body.data.summary.remaining, 5);
    assert.equal(matching.body.data.items[0].code, unused);
    const statusAfter = await service.status(a.id);
    assert.ok(statusAfter.enabled && statusAfter.canRedeem && statusAfter.completedTasks===0);
    assert.equal((await request(a,"POST","/redeem",{code})).statusCode,200);
  } finally {
    await runtime.close();
  }
});
