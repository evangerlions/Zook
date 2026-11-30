import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { readAiNovelImportContextBudget } from "../../src/modules/ai-novel/ai-novel-import-context-config.ts";
import { ApplicationError } from "../../src/shared/errors.ts";
import { decodeCreditsFixture, encryptCreditsFixture, startCreditsHttpRuntime } from "../support/credits-http-runtime.ts";

async function fixture(t: TestContext) {
  const oldTurn = "x".repeat(615_000);
  let retainedOldTurn: boolean | undefined;
  const f = await startCreditsHttpRuntime(0, "test", undefined, {
    provider: {
      async complete() { throw new Error("Expected a streaming upstream call"); },
      async *stream(request) {
        retainedOldTurn = request.messages.some((message) => message.content === oldTurn);
        yield { type: "content_delta", text: "Fixture response" };
        yield { type: "usage", usage: { promptTokens: 10, completionTokens: 2, totalTokens: 12 } };
        yield { type: "done", finishReason: "stop" };
      },
    },
  });
  t.after(async () => { await f.close(); await f.runtime.close(); });
  const { adminConsoleService: admin, appConfigService } = f.runtime.services;
  await appConfigService.setValue("ai_novel", "ai_novel.import_chapter_segmentation", JSON.stringify({ modelKey: "qwen3.6-plus" }));
  await f.runtime.services.aiNovelModelSelectionConfigService.updateConfig({
    schemaVersion: 1, chat: { default: [{ modelKey: "qwen3.6-plus", weight: 100 }] }, autoFree: { enabled: true },
  });

  return {
    admin,
    appConfigService,
    async sendsOldTurn(sceneKey: string, stream: boolean): Promise<boolean | undefined> {
      retainedOldTurn = undefined;
      const response = await fetch(`${f.url}/api/v1/ai_novel/ai/chat-completions`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${f.token}`, "X-App-Id": "ai_novel",
          "X-App-Version": "1.8.0", "Content-Type": "application/json",
        },
        body: JSON.stringify(encryptCreditsFixture({
          sceneKey, stream, agentProtocol: "pi-v1", maxTokens: 1000,
          messages: [{ role: "user", content: oldTurn }, { role: "user", content: "Latest request" }],
        })),
      });
      await response.text();
      assert.equal(response.status, 200);
      return retainedOldTurn;
    },
  };
}

test("the saved import budget applies to both import scenes, and restoration reapplies the default", async (t) => {
  const f = await fixture(t);
  assert.equal(await readAiNovelImportContextBudget(f.appConfigService), 202_000);
  const initial = await f.admin.updateConfig("ai_novel", JSON.stringify({ importBook: { coldChunkMaxK: 50 } }));
  assert.equal(await f.sendsOldTurn("import_book_agent", true), false);
  assert.equal(await f.sendsOldTurn("import_chapter_segmentation", false), false);
  assert.equal(await f.sendsOldTurn("chapter_draft", true), true);

  await f.admin.updateConfig("ai_novel", JSON.stringify({ importBook: { coldChunkMaxK: 50, serverContextBudgetTokens: 220_000 } }));
  assert.equal(await f.sendsOldTurn("import_book_agent", true), true);
  assert.equal(await f.sendsOldTurn("import_chapter_segmentation", false), true);

  await f.admin.restoreConfig("ai_novel", initial.revision!);
  assert.equal(await f.sendsOldTurn("import_book_agent", true), false);
});

test("invalid import budgets are rejected on save and historical restore", async (t) => {
  const f = await fixture(t);
  const invalid = JSON.stringify({ importBook: { serverContextBudgetTokens: 0 } });
  const invalidConfig = (error: unknown) =>
    error instanceof ApplicationError && error.code === "ADMIN_CONFIG_INVALID_JSON";
  await assert.rejects(f.admin.updateConfig("ai_novel", invalid), invalidConfig);
  const oldInvalid = await f.appConfigService.setValue("ai_novel", "admin.delivery_config", invalid);
  const valid = await f.admin.updateConfig("ai_novel", JSON.stringify({ importBook: { serverContextBudgetTokens: 220_000 } }));
  await assert.rejects(f.admin.restoreConfig("ai_novel", oldInvalid.revision), invalidConfig);
  assert.equal((await f.admin.getConfig("ai_novel")).revision, valid.revision);
});

test("delivery config validates import parallelism", async (t) => {
  const { admin } = await fixture(t);
  await assert.rejects(
    admin.updateConfig("ai_novel", JSON.stringify({ importBook: { maxParallelBatches: 1.5 } })),
    (error) => error instanceof ApplicationError && error.code === "ADMIN_CONFIG_INVALID_JSON",
  );
  const saved = await admin.updateConfig("ai_novel", JSON.stringify({ importBook: { maxParallelBatches: 2 } }));
  assert.equal((await admin.getConfig("ai_novel")).revision, saved.revision);
});

test("encrypted cold streams fill four slots, cap excess work, and expose paired checkpoints", async (t) => {
  let release!: () => void;
  const barrier = new Promise<void>((resolve) => { release = resolve; });
  let notifyReady!: () => void;
  const ready = new Promise<void>((resolve) => { notifyReady = resolve; });
  const observed: { model: string; tools: unknown }[] = [];
  const f = await startCreditsHttpRuntime(0, "test", undefined, {
    provider: {
      async complete() { throw new Error("Expected a streaming upstream call"); },
      async *stream(request) {
        observed.push({ model: request.model.modelKey, tools: request.providerOptions?.tools });
        if (observed.length === 4) notifyReady();
        await barrier;
        yield { type: "content_delta", text: "Fixture response" };
        yield { type: "usage", usage: { promptTokens: 10, completionTokens: 2, totalTokens: 12 } };
        yield { type: "done", finishReason: "stop" };
      },
    },
  });
  t.after(async () => { release(); await f.close(); await f.runtime.close(); });
  const provider = { key: "bailian", label: "Fixture", enabled: true, apiKey: "fixture-only", baseUrl: "https://fixture.invalid", timeoutMs: 10_000 };
  await f.runtime.services.commonLlmConfigService.updateConfig({
    enabled: true, defaultModelKey: "qwen3.6-plus", providers: [provider],
    models: ["qwen3.6-plus", "deepseek-v4-flash"].map((key) => ({
      key, label: key, kind: "chat", strategy: "fixed",
      routes: [{ provider: provider.key, providerModel: key, enabled: true, weight: 100 }],
    })),
  });
  await f.runtime.services.aiNovelModelSelectionConfigService.updateConfig({
    schemaVersion: 1, chat: { default: [{ modelKey: "qwen3.6-plus", weight: 100 }] }, autoFree: { enabled: true },
  });
  function send(stepName: string, suppliedTools: string[]) {
    return fetch(`${f.url}/api/v1/ai_novel/ai/chat-completions`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${f.token}`, "X-App-Id": "ai_novel",
        "X-App-Version": "1.8.0", "Content-Type": "application/json",
      },
      body: JSON.stringify(encryptCreditsFixture({
        sceneKey: "import_book_agent", stream: true, agentProtocol: "pi-v1", maxTokens: 1000,
        context: { stepName, suppliedTools },
        messages: [{ role: "user", content: "Test source for the import step." }],
      })),
    });
  }
  const summary = () => send("summarize_cold_batch", ["submit_rolling_snapshot"]);
  const active = Array.from({ length: 4 }, summary);
  try {
    await Promise.race([
      ready,
      ...active.map((request) => request.then(async (response) => {
        if (observed.length < 4) {
          assert.fail(`Request finished before four arrivals: ${response.status} ${await response.text()}`);
        }
      })),
      new Promise<never>((_, reject) => {
        const timer = setTimeout(() => reject(new Error(`Four provider requests did not arrive: ${JSON.stringify(observed.map(item => item.model))}`)), 3000);
        timer.unref();
      }),
    ]);
    assert.deepEqual(observed.map((request) => request.model), Array(4).fill("deepseek-v4-flash"));
    const excess = await summary();
    assert.equal(excess.status, 200);
    assert.deepEqual(await readEvents(excess), [{ statusCode: 409, code: "AINOVEL_CREDITS_JOB_CONFLICT" }]);
  } finally { release(); }
  for (const response of await Promise.all(active)) {
    assert.equal(response.status, 200);
    assert.ok((await readEvents(response)).some((event) => event.type === "done"));
  }
  const recent = await send("read_recent_checkpoint_groups", ["submit_import_checkpoint_snapshots"]);
  assert.ok((await readEvents(recent)).some((event) => event.type === "done"));
  assert.equal(recent.status, 200);
  assert.equal(observed.at(-1)?.model, "qwen3.6-plus");
  const tools = observed.at(-1)?.tools as Array<{
    function: { name: string; parameters: { properties: { snapshots: { minItems: number; maxItems?: number } } } };
  }>;
  assert.deepEqual(tools.map((tool) => tool.function.name), ["submit_import_checkpoint_snapshots"]);
  const snapshots = tools[0].function.parameters.properties.snapshots;
  assert.equal(snapshots.minItems, 2);
  assert.equal(snapshots.maxItems, undefined);
});

async function readEvents(response: Response): Promise<Record<string, unknown>[]> {
  const lines = (await response.text()).split("\n").filter((line) => line.startsWith("data: "));
  return lines.map((line) => {
    const event = decodeCreditsFixture(JSON.parse(line.slice(6)));
    return (event.data ?? event) as Record<string, unknown>;
  });
}
