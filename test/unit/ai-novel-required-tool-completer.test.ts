import assert from "node:assert/strict";
import test from "node:test";

import {
  LLMManager,
  type LLMCompletionResult,
  type LLMMessage,
  type LLMProvider,
  type LLMStreamEvent,
} from "../../src/services/llm-manager.ts";
import { completeRequiredToolViaStream } from "../../src/modules/ai-novel/ai-novel-required-tool-completer.ts";

test("required-tool retry compacts old history before its second provider request", async () => {
  const largeToolOutput = "x".repeat(600_000);
  // 重试轮内容要与旧工具结果合计越过 0.98×256k 的压缩预算（ASCII 估算 1/3 token/字），
  // 第一轮 200k 估算仍在预算内不压缩，第二轮约 300k 才触发历史压缩。
  const retryResponse = "y".repeat(300_000);
  const captured: LLMMessage[][] = [];
  const provider: LLMProvider = {
    async complete(request): Promise<LLMCompletionResult> {
      return {
        provider: request.model.provider,
        modelKey: request.model.modelKey,
        providerModel: request.model.providerModel,
        text: "unused",
      };
    },
    async *stream(request): AsyncIterable<LLMStreamEvent> {
      captured.push(request.messages);
      if (captured.length === 1) {
        yield { type: "content_delta", text: retryResponse };
        yield {
          type: "usage",
          usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15 },
        };
        yield { type: "done", finishReason: "stop" };
        return;
      }
      yield {
        type: "usage",
        usage: { promptTokens: 20, completionTokens: 0, totalTokens: 20 },
      };
      yield {
        type: "tool_call",
        toolCall: {
          id: "call_required",
          name: "submit_result",
          input: { ok: true },
        },
      };
      yield { type: "done", finishReason: "tool_calls" };
    },
  };
  const manager = new LLMManager(
    { test: provider },
    {
      "test-model": {
        provider: "test",
        providerModel: "test-provider-model",
      },
    },
  );

  const result = await completeRequiredToolViaStream(manager, {
    sceneRouteKey: "chapter_summary",
    modelKey: "test-model",
    messages: [
      { role: "user", content: "old request" },
      {
        role: "assistant",
        content: "",
        toolCalls: [{ id: "call_old", name: "read", input: {} }],
      },
      { role: "tool", content: largeToolOutput, toolCallId: "call_old" },
      { role: "user", content: "latest request" },
    ],
    temperature: 0,
    maxTokens: 0,
    forcedToolName: "submit_result",
  });

  assert.equal(result.toolCalls?.[0]?.name, "submit_result");
  assert.equal(captured.length, 2);
  assert.equal(captured[0]?.find((item) => item.toolCallId === "call_old")?.content, largeToolOutput);
  assert.equal(captured[1]?.some((item) => item.toolCallId === "call_old"), false);
  assert.equal(captured[1]?.at(-1)?.content?.includes("must now call submit_result"), true);
  assert.deepEqual(result.usage, {
    promptTokens: 30,
    completionTokens: 5,
    totalTokens: 35,
  });
});

test("required-tool failures carry aggregate provider usage for conversation records", async () => {
  let attempts = 0;
  const provider: LLMProvider = {
    async complete(): Promise<LLMCompletionResult> {
      throw new Error("complete should not be called");
    },
    async *stream(): AsyncIterable<LLMStreamEvent> {
      attempts += 1;
      yield { type: "content_delta", text: "retry" };
      yield {
        type: "usage",
        usage: { promptTokens: attempts * 10, completionTokens: 5, totalTokens: attempts * 10 + 5 },
      };
      yield { type: "done", finishReason: "stop" };
    },
  };
  const manager = new LLMManager(
    { test: provider },
    { "test-model": { provider: "test", providerModel: "test-provider-model" } },
  );

  await assert.rejects(
    () => completeRequiredToolViaStream(manager, {
      sceneRouteKey: "chapter_summary",
      modelKey: "test-model",
      messages: [{ role: "user", content: "latest request" }],
      temperature: 0,
      maxTokens: 0,
      forcedToolName: "submit_result",
    }),
    (error: unknown) => {
      const details = (error as { details?: { conversationUsage?: unknown } }).details;
      assert.deepEqual(details?.conversationUsage, {
        promptTokens: 30,
        completionTokens: 10,
        totalTokens: 40,
      });
      return true;
    },
  );
});

for (const [finish, maxContextTokens, skip] of [
  ["length", 150000, false], ["stop", 150000, false],
  ["length", 80000, false], ["length", 80000, true],
] as const) {
  test("missing tool retry budget after " + finish + " context " + maxContextTokens + (skip ? " over budget" : ""), async () => {
    const limits: number[] = [];
    const manager = new LLMManager({ test: {
      async complete() { throw Error(); },
      async *stream(request): AsyncIterable<LLMStreamEvent> {
        limits.push(request.maxTokens!);
        if (limits.length === 1) {
          if (skip) yield { type: "reasoning_delta", text: "想".repeat(30000) };
          yield { type: "usage", usage: { promptTokens: 10, completionTokens: 65536,
            reasoningTokens: 65536, totalTokens: 65546 } };
          yield { type: "done", finishReason: finish };
        } else {
          yield { type: "tool_call", toolCall: { id: "1", name: "submit", input: {} } };
          yield { type: "done", finishReason: "tool_calls" };
        }
      },
    } }, { model: { provider: "test", providerModel: "model" } });
    const run = completeRequiredToolViaStream(manager, {
      maxContextTokens,
      sceneRouteKey: "chapter_summary", modelKey: "model", messages: [{ role: "user", content: "test" }],
      temperature: 0, maxTokens: 65536, forcedToolName: "submit",
    });
    if (skip) {
      await assert.rejects(run, /did not return required tool/);
      assert.deepEqual(limits, [65536]);
    } else {
      await run;
      assert.equal(limits.length, 2);
      if (maxContextTokens === 80000) assert.ok(limits[1] > 65536 && limits[1] < 80000);
      else assert.deepEqual(limits, [65536, finish === "length" ? 98304 : 65536]);
    }
  });
}
