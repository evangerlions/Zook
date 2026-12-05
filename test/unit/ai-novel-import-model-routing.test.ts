import assert from "node:assert/strict";
import test from "node:test";
import { AiNovelLlmService } from "../../src/modules/ai-novel/ai-novel-llm.service.ts";
import { IMPORT_LOW_REASONING_OPTION } from "../../src/services/llm-import-reasoning.ts";
import { estimateLlmContextRequestTokens } from "../../src/services/llm-usage-estimator.ts";
import type { LLMCompletionRequest } from "../../src/services/llm-manager-types.ts";
import { ApplicationError } from "../../src/shared/errors.ts";
import { unmeteredTestCreditsFlow } from "../support/unmetered-test-credits-flow.ts";

function fixture(upstreamError?: ApplicationError) {
  const models: string[] = [];
  const dispatched: LLMCompletionRequest[] = [];
  const service = new AiNovelLlmService(
    unmeteredTestCreditsFlow,
    {
      async completeViaStream(request: LLMCompletionRequest) {
        models.push(request.modelKey!);
        dispatched.push(request);
        return { text: "Summary", finishReason: "stop" };
      },
      async *stream(request: LLMCompletionRequest) {
        models.push(request.modelKey!);
        dispatched.push(request);
        if (upstreamError) throw upstreamError;
        yield { type: "content_delta", text: "Summary" };
        yield { type: "done", finishReason: "stop" };
      },
    } as never,
    {} as never,
    {
      getImportContextBudget: async () => 202_000,
      resolveChatModelKey: async (_identity: unknown, { selection }: { selection: { modelKey?: string } }) =>
        selection.modelKey ?? "auto-fixture",
    } as never,
  );
  return { models, service, dispatched };
}

function request(stepName: string, sceneKey = "import_book_agent") {
  return { sceneKey, context: { stepName }, messages: [{ role: "user", content: "Summarize this excerpt." }] };
}

async function consume(stream: AsyncIterable<unknown>) {
  for await (const _chunk of stream) {
    // Drain the stream so model routing and retry behavior run.
  }
}

test("Zook pins early summaries and requires the submit tool with thinking off", async () => {
  const { service, models, dispatched } = fixture();
  const body = {
    ...request("summarize_cold_batch"),
    agentProtocol: "pi-v1",
    context: {
      stepName: "summarize_cold_batch",
      suppliedTools: ["submit_rolling_snapshot", "read_imported_chapter_batch"],
    },
  };
  await service.createChatCompletion(body);
  await consume(service.createChatCompletionStream({
    ...body, modelSelection: { mode: "manual", modelKey: "manual-fixture" },
  }));
  assert.deepEqual(models, ["deepseek-v4-flash", "deepseek-v4-flash"]);
  for (const { providerOptions } of dispatched) {
    assert.equal(providerOptions?.enable_thinking, false);
    assert.equal(providerOptions?.[IMPORT_LOW_REASONING_OPTION], undefined);
    assert.equal(providerOptions?.tool_choice, "required");
    const tools = providerOptions?.tools as Array<{function: {name: string}}>;
    assert.deepEqual(tools.map((tool) => tool.function.name), ["submit_rolling_snapshot"]);
  }
});

test("legacy import and other steps and scenes keep their normal model selection", async () => {
  const { service, models, dispatched } = fixture();
  for (const step of ["read_cold_chunk", "generate_cold_snapshot", "read_aligned_recent_batch", "read_final_hot_batch"]) {
    await consume(service.createChatCompletionStream({
      ...request(step),
      modelSelection: { mode: "manual", modelKey: "manual-fixture" },
    }));
  }
  await consume(service.createChatCompletionStream(request("summarize_cold_batch", "write_turn")));
  assert.deepEqual(models, [...Array(4).fill("manual-fixture"), "auto-fixture"]);
  assert.deepEqual(dispatched.map(({ maxTokens }) => maxTokens),
    [49_152, 49_152, 49_152, 49_152, 65_536]);
  assert.deepEqual(dispatched.map(({ providerOptions }) => providerOptions?.[IMPORT_LOW_REASONING_OPTION]),
    [true, true, true, true, undefined]);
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
  const messages = [{ role: "user", content: "字".repeat(203_000) }];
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

test("import repair retains a near-limit request and reduces only the output allowance", async () => {
  const { service, dispatched } = fixture();
  const body = {
    ...request("generate_cold_snapshot"),
    context: { stepName: "generate_cold_snapshot", suppliedTools: ["submit_rolling_snapshot"] },
    agentProtocol: "pi-v1",
    maxTokens: 8_192,
    messages: [{ role: "user", content: "字".repeat(188_500) }],
  };
  const messages = [
    ...body.messages,
    {
      role: "assistant",
      content: "",
      toolCalls: [{
        id: "snapshot1",
        name: "submit_rolling_snapshot",
        input: { snapshot: "字".repeat(7_500) },
      }],
    },
    { role: "tool", toolCallId: "snapshot1", content: "Keep the snapshot within 4096 estimated tokens." },
    { role: "user", content: "<system-reminder>\nSubmit a shorter snapshot.\n</system-reminder>" },
  ];
  await service.createChatCompletion(body);
  assert.equal(dispatched[0]!.maxTokens, body.maxTokens);

  await service.createChatCompletion({ ...body, messages });
  await consume(service.createChatCompletionStream({ ...body, messages }));
  for (const providerRequest of dispatched.slice(1)) {
    assert.deepEqual(providerRequest.messages.filter((message) => message.role !== "system"), messages);
    assert.ok(providerRequest.maxTokens! < body.maxTokens);
    assert.ok(providerRequest.maxTokens! >= 4_096);
    assert.equal(estimateLlmContextRequestTokens(providerRequest) + providerRequest.maxTokens!, 202_000);
  }
  assert.equal(dispatched.length, 3);

  const nextUserMessage = { role: "user", content: "Please continue.\n" + messages.at(-1)!.content };
  await assert.rejects(
    service.createChatCompletion({ ...body, messages: [...messages.slice(0, -1), nextUserMessage] }),
    (error) => error instanceof ApplicationError && error.code === "AI_CONTEXT_TOO_LONG",
  );
});

test("final hot repair keeps the requested 48K or rejects before dispatch", async () => {
  const { service, dispatched } = fixture();
  const body = {
    ...request("read_final_hot_batch"),
    context: {
      stepName: "read_final_hot_batch",
      suppliedTools: ["submit_chapter_summaries", "submit_import_plan_update", "submit_hot_handoff"],
    },
    agentProtocol: "pi-v1",
    maxTokens: 49_152,
  };
  const repair = [
    {
      role: "assistant", content: "",
      toolCalls: [{
        id: "summary",
        name: "submit_chapter_summaries",
        input: { summaries: [{ chapterIndex: 99, summary: "字".repeat(7_500) }] },
      }],
    },
    { role: "tool", toolCallId: "summary", content: "Accepted" },
    { role: "user", content: "<system-reminder>\nSubmit the plan and handoff.\n</system-reminder>" },
  ];
  const messages = [{ role: "user", content: "字".repeat(135_000) }, ...repair];
  await service.createChatCompletion({ ...body, messages });
  await consume(service.createChatCompletionStream({ ...body, messages }));
  assert.deepEqual(dispatched.map(({ maxTokens }) => maxTokens), [49_152, 49_152]);

  const oversized = [{ role: "user", content: "字".repeat(150_000) }, ...repair];
  const isContextError = (error: unknown) =>
    error instanceof ApplicationError && error.code === "AI_CONTEXT_TOO_LONG";
  await assert.rejects(service.createChatCompletion({ ...body, messages: oversized }), isContextError);
  await assert.rejects(consume(service.createChatCompletionStream({ ...body, messages: oversized })), isContextError);
  assert.equal(dispatched.length, 2);
});

for (const [step, suppliedTools] of [
  ["summarize_cold_batch", ["submit_rolling_snapshot"]],
  ["generate_cold_snapshot", ["submit_rolling_snapshot"]],
  ["read_recent_checkpoint_groups", ["submit_chapter_summaries", "submit_checkpoint_snapshot"]],
  ["read_final_hot_batch", ["submit_chapter_summaries", "submit_import_plan_update", "submit_hot_handoff"]],
] as const) {
  test(`${step} repair cannot compact away its source and tool history`, async () => {
    const { service, dispatched } = fixture();
    const body = {
      ...request(step),
      context: { stepName: step, suppliedTools },
      agentProtocol: "pi-v1",
      maxTokens: 1_000,
      messages: [
        { role: "user", content: "字".repeat(195_000) },
        {
          role: "assistant",
          content: "",
          toolCalls: [{ id: "summary", name: suppliedTools[0], input: { snapshot: "字".repeat(10_000) } }],
        },
        { role: "tool", toolCallId: "summary", content: "Accepted" },
        { role: "user", content: "<system-reminder>Submit the snapshots.</system-reminder>" },
      ],
    };
    const isContextError = (error: unknown) =>
      error instanceof ApplicationError && error.code === "AI_CONTEXT_TOO_LONG" && error.statusCode === 413;
    await consume(service.createChatCompletionStream({ ...body, messages: body.messages.slice(0, 1) }));
    assert.equal(dispatched.length, 1);
    dispatched.length = 0;

    await assert.rejects(service.createChatCompletion(body), isContextError);
    await assert.rejects(consume(service.createChatCompletionStream(body)), isContextError);
    assert.deepEqual(dispatched, []);

    const messages = [{ role: "user", content: "Chapter text" }, ...body.messages.slice(1)];
    await consume(service.createChatCompletionStream({ ...body, messages }));
    assert.deepEqual(
      dispatched[0]!.messages.filter((message) => message.role !== "system"),
      messages,
    );
  });
}
