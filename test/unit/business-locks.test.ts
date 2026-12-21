import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import test from "node:test";
import { ConfigRevisionManager } from "../../src/infrastructure/kv/config-revision-manager.ts";
import { InMemoryKVBackend, KVManager } from "../../src/infrastructure/kv/kv-manager.ts";
import { createApplication } from "../support/create-test-application.ts";

test("global transactions are reserved for seed and startup only", async () => {
  const root = new URL("../../src/", import.meta.url);
  const callers: string[] = [];
  for (const path of await readdir(root, { recursive: true })) {
    if (!path.endsWith(".ts") || path.startsWith("testing/")) continue;
    const code = await readFile(new URL(path, root), "utf8");
    for (const _ of code.matchAll(/\.withExclusiveSession\b/g)) callers.push(path);
  }
  assert.deepEqual(callers.sort(), ["application-startup-config.ts", "infrastructure/database/postgres/postgres-database.ts"]);
});

test("concurrent config writers cannot overwrite each other's revisions", async () => {
  const kv = await KVManager.create({ backend: new InMemoryKVBackend() });
  const config = new ConfigRevisionManager(kv, { scope: "race" });
  const writes = await Promise.all(Array.from({ length: 12 }, (_, i) => config.update(String(i))));
  assert.equal(await config.getVersionCount(), 12);
  for (const write of writes) assert.deepEqual(await config.getVersion(write.revision), write);
});

test("parallel admin smoke requests claim once and do not hold the HTTP transaction", { timeout: 15000 }, async () => {
  const gate = Promise.withResolvers<void>();
  const entered = Promise.withResolvers<void>();
  let calls = 0;
  const runtime = await createApplication({
    adminBasicAuth: { username: "admin", password: "fixture" },
    llmProviders: { bailian: {
      async complete({ model }) {
        calls++;
        entered.resolve();
        await gate.promise;
        return { provider: model.provider, modelKey: model.modelKey, providerModel: model.providerModel,
          text: "ok", finishReason: "stop", usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 } };
      },
      async *stream() { throw Error("unexpected stream"); },
    } },
  });
  try {
    await runtime.services.commonLlmConfigService.updateConfig({
      enabled: true, defaultModelKey: "qwen3.6-plus",
      providers: [{ key: "bailian", label: "Fixture", enabled: true, apiKey: "fixture-only", baseUrl: "https://fixture.invalid", timeoutMs: 5000 }],
      models: [{ key: "qwen3.6-plus", label: "Chat", kind: "chat", strategy: "fixed",
        routes: [{ provider: "bailian", providerModel: "fixture-chat", enabled: true, weight: 100 }] }],
    });
    const run = () => runtime.app.handle({ method: "POST", path: "/api/v1/admin/apps/common/llm-service/smoke-test",
      headers: { authorization: "Basic " + Buffer.from("admin:fixture").toString("base64") } });
    const pending = [run(), run()];
    assert.equal((await Promise.race(pending)).statusCode, 429);
    await entered.promise;
    const reads = await Promise.all(Array.from({ length: 30 }, () =>
      runtime.app.handle({ method: "GET", path: "/api/v1/ai_novel/public/config", headers: {} })));
    assert.ok(reads.every(r => r.statusCode === 200));
    assert.equal(calls, 1);
    gate.resolve();
    assert.deepEqual((await Promise.all(pending)).map(r => r.statusCode).sort(), [200, 429]);
  } finally {
    gate.resolve();
    await runtime.close();
  }
});
