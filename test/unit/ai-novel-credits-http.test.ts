import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startCreditsHttpRuntime, encryptCreditsFixture, decodeCreditsFixture } from "../support/credits-http-runtime.ts";

test("fresh HTTP settles successful calls without client confirmation; failures and disconnects stay free", async () => {
  const logRoot = await mkdtemp(join(tmpdir(), "zook-credits-http-"));
  const previousLogs = process.env.ZOOK_LOCAL_FILE_LOGS;
  const previousRoot = process.env.ZOOK_LOG_DIR;
  process.env.ZOOK_LOCAL_FILE_LOGS = "1";
  process.env.ZOOK_LOG_DIR = logRoot;
  const fixture = await startCreditsHttpRuntime();
  const headers = { authorization: `Bearer ${fixture.token}`, "X-App-Id": "ai_novel", "X-App-Version": "1.6.0+1060002", "Content-Type": "application/json", "Accept-Language": "zh-CN" };
  const api = async (path: string, body?: object) => {
    const response = await fetch(fixture.url + "/api/v1/ai_novel/" + path, { headers, method: body ? "POST" : "GET", ...(body ? { body: JSON.stringify(body) } : {}) });
    return { status: response.status, ...await response.json() };
  };
  const chat = async (jobId: string, content = "write", version = headers["X-App-Version"], sceneKey = "write_turn") => {
    const response = await fetch(fixture.url + "/api/v1/ai_novel/ai/chat-completions", { headers: { ...headers, "X-App-Version": version }, method: "POST", body: JSON.stringify(encryptCreditsFixture({ sceneKey, agentProtocol: "pi-v1", messages: [{ role: "user", content }], context: { billingJobId: jobId }, stream: true })) });
    const text = await response.text();
    const events = text.split("\n").filter((line) => line.startsWith("data: ")).map((line) => decodeCreditsFixture(JSON.parse(line.slice(6)))).map((event) => event.data ?? event);
    return { status: response.status, events };
  };
  try {
    assert.equal((await fetch(fixture.url + "/api/v1/ai_novel/credits", { headers: { "X-App-Id": "ai_novel" } })).status, 401);
    assert.equal((await api("credits")).data.remainingMicros, 200_000_000);

    const first = await chat("client-choice-ignored");
    assert.equal(first.status, 200);
    assert.ok(first.events.some((event: any) => event.type === "content_delta"));
    assert.equal((first.events.at(-1) as any).type, "done");
    assert.equal((await api("credits")).data.remainingMicros, 198_600_000);
    // Same client ID cannot waive cost, collide with accounting or defer settlement.
    await chat("client-choice-ignored");
    assert.equal((await api("credits")).data.remainingMicros, 197_200_000);
    for (const outcome of ["success", "failure", "cancelled"]) {
      assert.equal((await api("credits/jobs/finish", { jobId: "client-choice-ignored", outcome })).status, 404);
    }
    assert.equal((await api("credits")).data.remainingMicros, 197_200_000);
    await chat("failed", "fail");
    assert.equal((await api("credits")).data.remainingMicros, 197_200_000);
    await chat("failed"); // Each successful retry has its own server-owned request.
    assert.equal((await api("credits")).data.remainingMicros, 195_800_000);
    const abort = new AbortController();
    const disconnect = await fetch(fixture.url + "/api/v1/ai_novel/ai/chat-completions", { headers, method: "POST", signal: abort.signal, body: JSON.stringify(encryptCreditsFixture({ sceneKey: "write_turn", agentProtocol: "pi-v1", messages: [{ role: "user", content: "disconnect" }], stream: true })) });
    await disconnect.body!.getReader().read();
    await fixture.disconnectReady;
    assert.equal(fixture.disconnectWaiting(), true, "provider is actively waiting before disconnect");
    abort.abort();
    // No client cleanup API. Natural server stream cleanup must free admission.
    let recovered;
    for (let attempt = 0; attempt < 30; attempt++) {
      recovered = await chat("recovered");
      if (recovered.events.at(-1)?.type === "done") break;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.equal(recovered?.events.at(-1)?.type, "done");
    assert.equal(fixture.disconnectAborts(), 1, "disconnect reaches the active provider signal");
    assert.equal((await api("credits")).data.remainingMicros, 194_400_000);
    await chat("exhaust", "exhaust");
    const callsBefore = fixture.calls();
    const denied = await chat("denied");
    assert.equal(fixture.calls(), callsBefore);
    assert.deepEqual(denied.events.slice(-2).map((e: any) => e.type), ["client_action", "done"]);
    assert.ok(denied.events.slice(0, -2).every((e: any) => e.type === "content_delta"));
    const deniedText = denied.events.slice(0, -2).map((event: any) => event.text).join("");
    const legacy = await chat("legacy-denied", "write", "1.5.0+1040101");
    const legacyText = "创作点已用完。请更新至最新版本后开通或升级会员，也可以等待额度刷新。";
    assert.equal(legacy.events.at(-1)?.type, "done");
    assert.ok(legacy.events.slice(0, -1).every((event: any) => event.type === "content_delta"));
    assert.equal(legacy.events.slice(0, -1).map((event: any) => event.text).join(""), legacyText);
    const legacyImport = await chat("legacy-import", "write", "1.5.0+1040101", "import_book_agent");
    assert.deepEqual(legacyImport.events.map((event: any) => event.type), ["tool_call_delta", "error"]);
    assert.equal(legacyImport.events[0].text, legacyText);
    assert.equal(legacyImport.events[1].payload.message, legacyText);
    const modernImport = await chat("modern-import", "write", "1.6.0", "import_book_agent");
    assert.deepEqual(modernImport.events.slice(-2).map((event: any) => event.type), ["client_action", "done"]);
    for (const [path, body] of [
      ["ai/chat-completions", { sceneKey: "write_turn", messages: [{ role: "user", content: "write" }], stream: false }],
      ["ai/embeddings", { sceneKey: "memory_embedding", input: ["memory"] }],
    ] as const) {
      const response = await fetch(fixture.url + "/api/v1/ai_novel/" + path, { headers: { ...headers, "X-App-Version": "1.5.0+1040101" }, method: "POST", body: JSON.stringify(encryptCreditsFixture(body)) });
      assert.equal(decodeCreditsFixture(await response.json()).message, legacyText);
    }
    for (const [path, body] of [
      ["ai/chat-completions", { sceneKey: "write_turn", messages: [{ role: "user", content: "write" }], context: { billingJobId: "complete-denied" }, stream: false }],
      ["ai/embeddings", { sceneKey: "memory_embedding", input: ["memory"], context: { billingJobId: "embed-denied" } }],
    ] as const) {
      const response = await api(path, encryptCreditsFixture(body));
      const payload = decodeCreditsFixture(response);
      assert.equal(payload.code, "AINOVEL_QUOTA_INSUFFICIENT");
      assert.equal(payload.message, deniedText);
      assert.equal((payload.data as any)?.clientAction?.name, "open_membership");
      assert.equal((payload.data as any)?.clientAction?.arguments?.reason, "quota_insufficient");
    }
    assert.equal(fixture.calls(), callsBefore);
    assert.equal((await api("credits")).data.remainingMicros, 0);
    const latest = JSON.parse(await readFile(join(logRoot, "api/latest.json"), "utf8"));
    const logs = await readFile(latest.path, "utf8");
    assert.match(logs, /AINovel credits call settled/);
    assert.match(logs, /AINovel credits admission denied/);
    const entries = logs.trim().split("\n").map((line) => JSON.parse(line));
    const cancelled = entries.find((entry) => entry.message === "AINovel credits request closed" && entry.outcome === "cancelled");
    assert.ok(cancelled?.requestId, "disconnect has a server request ID in the closing log");
    const admission = entries.find((entry) => entry.message === "AINovel credits request admitted" && entry.requestId === cancelled.requestId);
    assert.equal(admission?.sceneKey, "write_turn", "the cancelled request ID resolves to its scene");
    console.log(JSON.stringify({ evidence: "credits-http", pid: process.pid, url: fixture.url, logFile: latest.path, providerCalls: fixture.calls() }));
  } finally {
    await fixture.close();
    if (previousLogs === undefined) delete process.env.ZOOK_LOCAL_FILE_LOGS; else process.env.ZOOK_LOCAL_FILE_LOGS = previousLogs;
    if (previousRoot === undefined) delete process.env.ZOOK_LOG_DIR; else process.env.ZOOK_LOG_DIR = previousRoot;
  }
});
