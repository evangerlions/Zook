import { StructuredLogger } from "../../src/infrastructure/logging/pino-logger.module.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { CompactionRecovery, trimHistory } from "../../src/modules/ai-novel/compaction-recovery.ts";
import { maskCompactionKeywords } from "../../src/services/mask-compaction-keywords.ts";
import { ApplicationError } from "../../src/shared/errors.ts";
import { CompactionCounters } from "../../src/modules/ops/compaction-counters.ts";
import { KVManager } from "../../src/infrastructure/kv/kv-manager.ts";

const prompt = (text: string) =>
  `<conversation>\n${text}\n</conversation>\n\n<previous-summary>old</previous-summary>\nInstructions`;
const body = {
  scene_key: "chat_compaction",
  messages: [
    {
      role: "user",
      content: prompt("[User]: " + "旧".repeat(6000) + "\n\n[Assistant]: 最近的回复\n\n[User]: 最新的问题"),
    },
  ],
};

test("mask repeated and normalized terms without breaking Pi boundaries", () => {
  const text = prompt("[User]: ＡbＣ\n  d 绝密\n\n[Assistant]: 绝密");
  const rules = ["abc d", "绝密", "Assistant"].map((term, i) => ({ term, enabled: i < 2, id: String(i) }));
  const masked = maskCompactionKeywords(text, rules);
  assert.equal(masked?.text, prompt("[User]: ** **\n\n[Assistant]: **"));
  assert.equal(masked?.count, 3);
});

test("trim only older messages and preserve valid Unicode for one oversized message", () => {
  assert.equal(trimHistory(body.messages[0]!.content), "[Assistant]: 最近的回复\n\n[User]: 最新的问题");
  const tail = trimHistory(prompt("[User]: " + "🚀".repeat(3000) + "完"));
  assert.ok(tail.endsWith("🚀完") && !tail.includes("�") && Buffer.byteLength(tail) <= 8192);
});

test("explicit provider rejection replaces partial stream, network errors and ordinary chat still fail", async () => {
  const recovery = new CompactionRecovery();
  const refused = new ApplicationError(502, "AI_UPSTREAM_BAD_GATEWAY", "rejected", {
    errorCode: "DataInspectionFailed",
  });
  const run = async function* () {
    yield { type: "content_delta" as const, text: "partial" };
    throw refused;
  };
  const events = await Array.fromAsync(recovery.stream(body, {}, run));
  assert.deepEqual(
    events.map((e) => e.type),
    ["content_delta", "done"],
  );
  assert.equal(
    events[0]?.type === "content_delta" && events[0].text,
    "[Assistant]: 最近的回复\n\n[User]: 最新的问题",
  );
  await assert.rejects(Array.fromAsync(recovery.stream({ ...body, scene_key: "write_turn" }, {}, run)), refused);
  await assert.rejects(
    recovery.complete(body, {}, async () => {
      throw new Error("network");
    }),
    /network/,
  );
  const blocked = new ApplicationError(422, "AI_INPUT_CONTENT_SENSITIVE", "blocked");
  await assert.rejects(
    new CompactionRecovery({
      assertUserInputAllowed: async () => {
        throw blocked;
      },
    }).complete(body, {}, async () => {
      throw refused;
    }),
    blocked,
  );
});

test("compaction totals expire from the 15 minute window independently", async () => {
  const counters = new CompactionCounters(await KVManager.create({ redisUrl: "" }));
  const now = Date.now();
  await counters.record("failed", now - 900000);
  await counters.record("failed", now);
  await counters.record("keywordMasked", now);
  await counters.record("hardTrim", now);
  assert.deepEqual(await counters.summary(now), { failed: 1, keywordMasked: 1, hardTrim: 1 });
});

test("failed compaction identifies the account and the individual retry", async () => {
  const logger = new StructuredLogger("test");
  const recovery = new CompactionRecovery(undefined, logger);
  for (const requestId of ["first", "retry"]) {
    await assert.rejects(recovery.complete(body, { userId: "user_alice", routingIdentity: { did: "web_AbC-123" }, requestId }, async () => {
      throw new Error("network");
    }), /network/);
  }
  assert.deepEqual(
    logger.records.filter(r => r.message === "chat_compaction.failed").map(r => [r.uid, r.did, r.requestId]),
    [["user_alice", "web_AbC-123", "first"], ["user_alice", "web_AbC-123", "retry"]],
  );
});
