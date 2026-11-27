import assert from "node:assert/strict";
import test from "node:test";
import { AiNovelLlmService } from "../../src/modules/ai-novel/ai-novel-llm.service.ts";
import type { LLMCompletionRequest } from "../../src/services/llm-manager-types.ts";
import { ApplicationError } from "../../src/shared/errors.ts";
import { unmeteredTestCreditsFlow } from "../support/unmetered-test-credits-flow.ts";

function fixture(upstreamError?: ApplicationError) {
  const models: string[] = [];
  const service = new AiNovelLlmService(
    unmeteredTestCreditsFlow,
    {
      async completeViaStream(request: LLMCompletionRequest) {
        models.push(request.modelKey!);
        return { text: "Summary", finishReason: "stop" };
      },
      async *stream(request: LLMCompletionRequest) {
        models.push(request.modelKey!);
        if (upstreamError) throw upstreamError;
        yield { type: "content_delta", text: "Summary" };
        yield { type: "done", finishReason: "stop" };
      },
    } as never,
    {} as never,
    {
      getImportContextBudget: async () => 192_000,
      resolveChatModelKey: async (_identity: unknown, { selection }: { selection: { modelKey?: string } }) =>
        selection.modelKey ?? "auto-fixture",
    } as never,
  );
  return { models, service };
}

function request(stepName: string, sceneKey = "import_book_agent") {
  return { sceneKey, context: { stepName }, messages: [{ role: "user", content: "Summarize this excerpt." }] };
}

async function consume(stream: AsyncIterable<unknown>) {
  for await (const _chunk of stream) {
    // Drain the stream so model routing and retry behavior run.
  }
}

test("Zook pins the earlier-chapter summary step for Auto and manual requests", async () => {
  const { service, models } = fixture();
  await service.createChatCompletion(request("summarize_cold_batch"));
  await consume(service.createChatCompletionStream({
    ...request("summarize_cold_batch"),
    modelSelection: { mode: "manual", modelKey: "manual-fixture" },
  }));
  assert.deepEqual(models, ["deepseek-v4-flash", "deepseek-v4-flash"]);
});

test("legacy import and other steps and scenes keep their normal model selection", async () => {
  const { service, models } = fixture();
  for (const step of ["read_cold_chunk", "generate_cold_snapshot", "read_aligned_recent_batch", "read_final_hot_batch"]) {
    await consume(service.createChatCompletionStream({
      ...request(step),
      modelSelection: { mode: "manual", modelKey: "manual-fixture" },
    }));
  }
  await consume(service.createChatCompletionStream(request("summarize_cold_batch", "write_turn")));
  assert.deepEqual(models, [...Array(4).fill("manual-fixture"), "auto-fixture"]);
});

test("a fixed summary batch does not switch to another logical model on an upstream timeout", async () => {
  const { service, models } = fixture(
    new ApplicationError(504, "LLM_PROVIDER_REQUEST_FAILED", "timeout", { reason: "timeout" }),
  );
  await assert.rejects(() => consume(service.createChatCompletionStream(request("summarize_cold_batch"))), /timed out/);
  assert.deepEqual(models, ["deepseek-v4-flash"]);
});

test("oversized new import steps are rejected before dispatch in both completion paths", async () => {
  const { service, models } = fixture();
  const messages = [{ role: "user", content: "字".repeat(193_000) }];
  const isContextError = (error: unknown) =>
    error instanceof ApplicationError && error.code === "AI_CONTEXT_TOO_LONG" && error.statusCode === 413;
  await assert.rejects(service.createChatCompletion({
    ...request("generate_cold_snapshot"), messages,
  }), isContextError);
  await assert.rejects(consume(service.createChatCompletionStream({
    ...request("read_recent_checkpoint_groups"), messages,
  })), isContextError);
  assert.deepEqual(models, []);
});
