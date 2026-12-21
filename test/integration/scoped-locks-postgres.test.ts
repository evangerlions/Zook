import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { PostgresDatabase } from "../../src/infrastructure/database/postgres/postgres-database.ts";
import { AiNovelCreditsService } from "../../src/modules/ai-novel/credits/ai-novel-credits.service.ts";

// PostgresDatabase.create initializes the whole schema. Require a dedicated test database.
const url = process.env.SCOPED_LOCKS_TEST_DATABASE_URL;
if (url) assert.match(new URL(url).pathname, /^\/[a-z0-9_]*_test_[a-z0-9_]+$/i);
test("independent owners proceed during maintenance and credits roll back with their caller on a one-slot pool",
  { skip: !url, timeout: 30000 }, async () => {
    const a = await PostgresDatabase.create(url!, {}, {poolMax: 1});
    const b = await PostgresDatabase.create(url!, {}, {poolMax: 1});
    const uid = randomUUID();
    const credits = new AiNovelCreditsService(b.aiNovelCreditsStore, async () => "free");
    try {
      await a.withExclusiveSession(() => b.withAppUserDataTransaction("ai_novel", uid, () => b.findUserById(uid)));
      const before = await credits.balanceMicros(uid);
      await assert.rejects(b.withAiNovelAccounts([uid], async () => {
        await b.aiNovelCreditsStore.transact(uid, "", state => { state.account!.periodicMicros = "0"; });
        throw Error("rollback-fixture");
      }), /rollback-fixture/);
      assert.deepEqual(await credits.balanceMicros(uid), before);
      await b.withAiNovelAccounts([uid], async () => {
        const change = (fail: boolean) => b.aiNovelCreditsStore.transact(uid, "", state => {
          const value = BigInt(state.account!.periodicMicros);
          state.account!.periodicMicros = String(value - 1n);
          if (fail) throw Error("reject-change");
        });
        await Promise.all([change(false), assert.rejects(change(true), /reject-change/), change(false)]);
      });
      const persisted = await b.aiNovelCreditsStore.transact(uid, "", state => state.account!.periodicMicros);
      assert.equal(BigInt(persisted), BigInt(before.periodicMicros) - 2n);
      let siblingFinished = false;
      await assert.rejects(b.withAiNovelAccounts([uid], async () => {
        await Promise.all([
          b.aiNovelCreditsStore.transact(uid, "", () => { throw Error("first-failed"); }),
          b.aiNovelCreditsStore.transact(uid, "", state => {
            state.account!.periodicMicros = "0";
            siblingFinished = true;
          }),
        ]);
      }), /first-failed/);
      assert.equal(siblingFinished, true);
      assert.equal(await b.aiNovelCreditsStore.transact(uid, "", state => state.account!.periodicMicros), persisted);
      let sameEntered = false;
      let pending: Promise<void> | undefined;
      await a.withResourceTransaction(["key:" + uid], async () => {
        await b.withResourceTransaction(["other:" + uid], () => b.findUserById(uid));
        pending = b.withResourceTransaction(["key:" + uid], () => { sameEntered = true; });
        await new Promise(resolve => setTimeout(resolve, 100));
        assert.equal(sameEntered, false);
      });
      await pending;
      assert.equal(sameEntered, true);
    } finally {
      await Promise.all([a.close(), b.close()]);
    }
  });

test("BodyLog purchase and event share the transaction and a refund survives a replay",
  { skip: !url, timeout: 30000 }, async () => {
    const db = await PostgresDatabase.create(url!, {}, { poolMax: 1 });
    const uid = randomUUID();
    const now = new Date().toISOString();
    const receipt = {
      id: randomUUID(), appId: "bodylog", userId: uid, tier: "pro" as const,
      startedAt: now, expiresAt: "2099-01-01T00:00:00.000Z", originalTransactionId: "ios:" + randomUUID(),
      autoRenew: false, createdAt: now, updatedAt: now,
    };
    const store = db.getSubscriptionStore();
    try {
      await assert.rejects(db.withResourceTransaction(["bodylog:purchase:" + receipt.id], async () => {
        await db.insertUser({ id: uid, email: uid + "@example.invalid", passwordHash: "fixture",
          passwordAlgo: "fixture", status: "ACTIVE", createdAt: now });
        await store.upsertUserSubscription(receipt);
        const event = { id: randomUUID(), subscriptionId: receipt.id, tier: receipt.tier, metadata: {},
          occurredAt: now, eventType: "created" as const };
        await store.insertSubscriptionEvent(event);
        await store.insertSubscriptionEvent(event);
        assert.equal((await store.findActiveUserSubscription("bodylog", uid))?.id, receipt.id);
        await store.upsertUserSubscription({ ...receipt, expiresAt: now });
        await assert.rejects(async () => store.upsertUserSubscription(receipt), /more recent purchase/);
        assert.equal(await store.findActiveUserSubscription("bodylog", uid), null);
        throw Error("rollback-purchase");
      }), /rollback-purchase/);
      assert.equal(await db.findUserById(uid), undefined);
    } finally {
      await db.close();
    }
  });
