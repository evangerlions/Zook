import assert from "node:assert/strict";
import test from "node:test";
import { StructuredLogger } from "../../src/infrastructure/logging/pino-logger.module.ts";
import { BailianOpenAICompatibleProvider } from "../../src/services/bailian-openai-compatible-provider.ts";
import { resolveStreamTimeouts } from "../../src/services/bailian-openai-compatible-utils.ts";
import type { ResolvedEmbeddingRequest } from "../../src/services/embedding-manager.ts";
import { LlmCallerCancelledError } from "../../src/services/llm-caller-cancellation.ts";
import type {
  LLMStreamEvent,
  ResolvedLLMCompletionRequest,
} from "../../src/services/llm-manager.ts";

function createResolvedRequest(
  providerOptions?: Record<string, unknown>,
): ResolvedLLMCompletionRequest {
  return {
    model: {
      provider: "bailian",
      modelKey: "kimi2.5",
      resolvedModelKey: "kimi2.5",
      providerModel: "kimi/kimi-k2.5",
    },
    messages: [
      {
        role: "system",
        content: "You are helpful.",
      },
      {
        role: "user",
        content: "hello",
      },
    ],
    temperature: 0.2,
    maxTokens: 128,
    providerOptions,
  };
}

test("bailian provider aborts upstream streaming when the caller cancels", async () => {
  const caller = new AbortController();
  let upstreamSignal: AbortSignal | undefined;
  const provider = new BailianOpenAICompatibleProvider({
    fetchImplementation: async (_input, init) => {
      upstreamSignal = init?.signal ?? undefined;
      const signal = upstreamSignal;
      return new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            signal?.addEventListener("abort", () => {
              controller.error(signal.reason ?? new Error("aborted"));
            });
          },
        }),
        { status: 200 },
      );
    },
  });
  const iterator = provider
    .stream({ ...createResolvedRequest(), signal: caller.signal })
    [Symbol.asyncIterator]();

  const pending = iterator.next();
  await new Promise((resolve) => setImmediate(resolve));
  caller.abort(new DOMException("Client disconnected.", "AbortError"));

  await assert.rejects(
    pending,
    (error: unknown) => error instanceof LlmCallerCancelledError,
  );
  assert.equal(upstreamSignal?.aborted, true);
});

test("provider failure diagnostic records the pre-header stage and proxy correlation id", async () => {
  const failures: Array<Record<string, unknown>> = [];
  let diagnosticId: string | undefined;
  const provider = new BailianOpenAICompatibleProvider({
    providerName: "bai",
    fetchImplementation: async (_input, init) => {
      diagnosticId = new Headers(init?.headers).get("x-zook-diagnostic-id") ?? undefined;
      throw Object.assign(new Error("socket timeout"), { code: "ETIMEDOUT" });
    },
    diagnostics: {
      reportFailure: (input) => {
        failures.push(input as unknown as Record<string, unknown>);
      },
    },
  });

  await assert.rejects(collectEvents(provider.stream(createResolvedRequest())));

  assert.match(diagnosticId ?? "", /^[0-9a-f-]{36}$/i);
  assert.equal(failures.length, 1);
  assert.equal(failures[0]?.diagnosticId, diagnosticId);
  assert.equal(failures[0]?.lastCompletedStage, "request_started");
  assert.equal(failures[0]?.responseStatus, undefined);
  assert.equal(failures[0]?.errorReason, "network_error");
  assert.equal(failures[0]?.bodyBytes, 0);
});

test("provider failure diagnostic records first response bytes and SSE progress", async () => {
  const failures: Array<Record<string, unknown>> = [];
  const event = 'data: {"choices":[{"delta":{"content":"partial"}}]}\n\n';
  const provider = new BailianOpenAICompatibleProvider({
    providerName: "bai",
    fetchImplementation: async () => {
      let sentEvent = false;
      return new Response(
        new ReadableStream<Uint8Array>({
          pull(controller) {
            if (!sentEvent) {
              sentEvent = true;
              controller.enqueue(new TextEncoder().encode(event));
              return;
            }
            controller.error(Object.assign(new Error("socket timeout"), { code: "ETIMEDOUT" }));
          },
        }),
        { status: 200 },
      );
    },
    diagnostics: {
      reportFailure: (input) => {
        failures.push(input as unknown as Record<string, unknown>);
      },
    },
  });

  await assert.rejects(collectEvents(provider.stream(createResolvedRequest())));

  assert.equal(failures.length, 1);
  assert.equal(failures[0]?.lastCompletedStage, "sse_event");
  assert.equal(failures[0]?.sseEventCount, 1);
  assert.equal(failures[0]?.bodyBytes, new TextEncoder().encode(event).byteLength);
  assert.equal(typeof failures[0]?.responseHeadersMs, "number");
  assert.equal(typeof failures[0]?.firstBodyByteMs, "number");
  assert.equal(typeof failures[0]?.firstSseEventMs, "number");
});

function createResolvedEmbeddingRequest(
  providerOptions?: Record<string, unknown>,
): ResolvedEmbeddingRequest {
  return {
    model: {
      provider: "bailian",
      modelKey: "novel-embedding",
      resolvedModelKey: "novel-embedding",
      providerModel: "text-embedding-v4",
    },
    input: ["hello world"],
    providerOptions,
  };
}

function createJsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json",
    },
  });
}

function createSseResponse(events: string[]): Response {
  const encoder = new TextEncoder();
  return new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        for (const event of events) {
          controller.enqueue(encoder.encode(event));
        }
        controller.close();
      },
    }),
    {
      status: 200,
      headers: {
        "Content-Type": "text/event-stream",
      },
    },
  );
}

async function collectEvents(
  stream: AsyncIterable<LLMStreamEvent>,
): Promise<LLMStreamEvent[]> {
  const events: LLMStreamEvent[] = [];
  for await (const event of stream) {
    events.push(event);
  }
  return events;
}

test("bailian omits an unspecified temperature from streamed requests", async () => {
  let body: Record<string, unknown> | undefined;
  const provider = new BailianOpenAICompatibleProvider({
    apiKey: "mock-bailian-key",
    fetchImplementation: async (_input, init) => {
      body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return createSseResponse(['data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\n', 'data: [DONE]\n\n']);
    },
  });
  await collectEvents(provider.stream({ ...createResolvedRequest(), temperature: undefined }));
  assert.ok(body);
  assert.equal(Object.hasOwn(body, "temperature"), false);
});

test("bailian provider sends the expected completion request and parses the response", async () => {
  let capturedUrl: string | undefined;
  let capturedInit: RequestInit | undefined;
  const provider = new BailianOpenAICompatibleProvider({
    apiKey: "mock-bailian-key",
    fetchImplementation: async (input, init) => {
      capturedUrl = String(input);
      capturedInit = init;
      return createJsonResponse({
        id: "chatcmpl-test-id",
        choices: [
          {
            message: {
              content: "2",
              reasoning_content: "basic arithmetic",
            },
            finish_reason: "stop",
          },
        ],
        usage: {
          prompt_tokens: 12,
          completion_tokens: 4,
          total_tokens: 16,
          completion_tokens_details: {
            reasoning_tokens: 3,
          },
        },
      });
    },
  });

  const result = await provider.complete(
    createResolvedRequest({
      enable_thinking: true,
    }),
  );

  assert.equal(
    capturedUrl,
    "https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions",
  );
  assert.equal(capturedInit?.method, "POST");
  assert.equal(
    (capturedInit?.headers as Record<string, string>).Authorization,
    "Bearer mock-bailian-key",
  );
  const parsedBody = JSON.parse(String(capturedInit?.body)) as Record<
    string,
    unknown
  >;
  assert.equal(parsedBody.model, "kimi/kimi-k2.5");
  assert.equal(parsedBody.enable_thinking, true);
  assert.equal(parsedBody.temperature, 0.2);
  assert.equal(parsedBody.max_tokens, 128);
  assert.deepEqual(parsedBody.messages, createResolvedRequest().messages);

  assert.equal(result.text, "2");
  assert.equal(result.reasoningText, "basic arithmetic");
  assert.equal(result.finishReason, "stop");
  assert.equal(result.providerRequestId, "chatcmpl-test-id");
  assert.deepEqual(result.usage, {
    promptTokens: 12,
    completionTokens: 4,
    totalTokens: 16,
    reasoningTokens: 3,
  });
});

test("bailian provider sends assistant reasoning content in OpenAI-compatible history", async () => {
  let capturedInit: RequestInit | undefined;
  const provider = new BailianOpenAICompatibleProvider({
    fetchImplementation: async (_input, init) => {
      capturedInit = init;
      return createJsonResponse({
        choices: [{ message: { content: "ok" }, finish_reason: "stop" }],
        usage: {
          prompt_tokens: 30,
          completion_tokens: 2,
          total_tokens: 32,
        },
      });
    },
  });

  await provider.complete({
    ...createResolvedRequest({
      enable_thinking: true,
    }),
    messages: [
      {
        role: "assistant",
        reasoningContent: "previous hidden chain",
        toolCalls: [
          {
            id: "call_1",
            name: "lookup",
            input: { query: "chapter context" },
          },
        ],
      },
      {
        role: "tool",
        toolCallId: "call_1",
        content: "tool result",
      },
      {
        role: "user",
        content: "continue",
      },
    ],
  });

  const body = JSON.parse(String(capturedInit?.body)) as Record<
    string,
    unknown
  >;
  const messages = body.messages as Array<Record<string, unknown>>;
  assert.equal(messages[0]?.role, "assistant");
  assert.equal("content" in messages[0]!, false);
  assert.equal(messages[0]?.reasoning_content, "previous hidden chain");
  assert.ok(Array.isArray(messages[0]?.tool_calls));
});

test("bailian provider keeps an empty DeepSeek reasoning field on tool-call history", async () => {
  let capturedInit: RequestInit | undefined;
  const provider = new BailianOpenAICompatibleProvider({
    fetchImplementation: async (_input, init) => {
      capturedInit = init;
      return createJsonResponse({
        choices: [{ message: { content: "ok" }, finish_reason: "stop" }],
        usage: {
          prompt_tokens: 30,
          completion_tokens: 2,
          total_tokens: 32,
        },
      });
    },
  });

  await provider.complete({
    ...createResolvedRequest({
      enable_thinking: true,
      tools: [
        {
          type: "function",
          function: {
            name: "lookup",
            description: "Look up context",
            parameters: { type: "object", properties: {} },
          },
        },
      ],
    }),
    model: {
      provider: "bai",
      modelKey: "deepseek-v4-flash",
      resolvedModelKey: "deepseek-v4-flash",
      providerModel: "deepseek-v4-flash",
    },
    messages: [
      {
        role: "assistant",
        content: "previous answer",
      },
      {
        role: "assistant",
        content: "",
        toolCalls: [
          {
            id: "call_1",
            name: "lookup",
            input: { query: "chapter context" },
          },
        ],
      },
      {
        role: "tool",
        toolCallId: "call_1",
        content: "tool result",
      },
      {
        role: "user",
        content: "continue",
      },
    ],
  });

  const body = JSON.parse(String(capturedInit?.body)) as Record<
    string,
    unknown
  >;
  const messages = body.messages as Array<Record<string, unknown>>;
  assert.equal(messages[0]?.reasoning_content, "");
  assert.equal(messages[1]?.reasoning_content, "");
  assert.ok(Array.isArray(messages[1]?.tool_calls));
});

test("bailian provider does not add DeepSeek reasoning placeholders to other models", async () => {
  let capturedInit: RequestInit | undefined;
  const provider = new BailianOpenAICompatibleProvider({
    fetchImplementation: async (_input, init) => {
      capturedInit = init;
      return createJsonResponse({
        choices: [{ message: { content: "ok" }, finish_reason: "stop" }],
        usage: {
          prompt_tokens: 30,
          completion_tokens: 2,
          total_tokens: 32,
        },
      });
    },
  });

  await provider.complete({
    ...createResolvedRequest({
      enable_thinking: true,
      tools: [
        {
          type: "function",
          function: {
            name: "lookup",
            description: "Look up context",
            parameters: { type: "object", properties: {} },
          },
        },
      ],
    }),
    messages: [
      {
        role: "assistant",
        content: "",
        toolCalls: [
          {
            id: "call_1",
            name: "lookup",
            input: { query: "chapter context" },
          },
        ],
      },
    ],
  });

  const body = JSON.parse(String(capturedInit?.body)) as Record<
    string,
    unknown
  >;
  const messages = body.messages as Array<Record<string, unknown>>;
  assert.equal("reasoning_content" in messages[0]!, false);
});

test("bailian provider parses non-streaming completion tool calls", async () => {
  const provider = new BailianOpenAICompatibleProvider({
    fetchImplementation: async () =>
      createJsonResponse({
        id: "chatcmpl-tool-id",
        choices: [
          {
            message: {
              content: null,
              tool_calls: [
                {
                  id: "tool-call-1",
                  type: "function",
                  function: {
                    name: "submit_chapter_summary",
                    arguments:
                      '{"summary":"雨夜事故引出调查线索","facts":{"actualEvents":["事故"]}}',
                  },
                },
              ],
            },
            finish_reason: "tool_calls",
          },
        ],
      }),
  });

  const result = await provider.complete(createResolvedRequest());

  assert.equal(result.text, "");
  assert.equal(result.finishReason, "tool_calls");
  assert.equal(result.providerRequestId, "chatcmpl-tool-id");
  assert.deepEqual(result.toolCalls, [
    {
      id: "tool-call-1",
      name: "submit_chapter_summary",
      input: {
        summary: "雨夜事故引出调查线索",
        facts: {
          actualEvents: ["事故"],
        },
      },
    },
  ]);
});

test("bailian provider parses reasoning, content, usage and done events from SSE", async () => {
  const provider = new BailianOpenAICompatibleProvider({
    fetchImplementation: async () =>
      createSseResponse([
        'data: {"choices":[{"delta":{"reasoning_content":"step 1"},"finish_reason":null}]}\n\n',
        'data: {"choices":[{"delta":{"content":"Hello"},"finish_reason":null}]}\n\n',
        'data: {"choices":[{"delta":{"content":" world"},"finish_reason":"stop"}]}\n\n',
        'data: {"choices":[],"usage":{"prompt_tokens":10,"completion_tokens":20,"total_tokens":30,"completion_tokens_details":{"reasoning_tokens":7}}}\n\n',
        "data: [DONE]\n\n",
      ]),
  });

  const events = await collectEvents(
    provider.stream(
      createResolvedRequest({
        enable_thinking: true,
      }),
    ),
  );

  assert.deepEqual(events, [
    {
      type: "reasoning_delta",
      text: "step 1",
      rawEvent:
        '{"choices":[{"delta":{"reasoning_content":"step 1"},"finish_reason":null}]}',
    },
    {
      type: "content_delta",
      text: "Hello",
      rawEvent:
        '{"choices":[{"delta":{"content":"Hello"},"finish_reason":null}]}',
    },
    {
      type: "content_delta",
      text: " world",
      rawEvent:
        '{"choices":[{"delta":{"content":" world"},"finish_reason":"stop"}]}',
    },
    {
      type: "usage",
      usage: {
        promptTokens: 10,
        completionTokens: 20,
        totalTokens: 30,
        reasoningTokens: 7,
      },
      rawEvent:
        '{"choices":[],"usage":{"prompt_tokens":10,"completion_tokens":20,"total_tokens":30,"completion_tokens_details":{"reasoning_tokens":7}}}',
    },
    { type: "done", finishReason: "stop" },
  ]);
});

test("bailian provider does not abort an active stream by total request timeout", async () => {
  const encoder = new TextEncoder();
  let capturedSignal: AbortSignal | undefined;
  const provider = new BailianOpenAICompatibleProvider({
    fetchImplementation: async (_input, init) => {
      capturedSignal = init?.signal ?? undefined;
      return new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            capturedSignal?.addEventListener("abort", () => {
              controller.error(capturedSignal?.reason ?? new Error("aborted"));
            });
            controller.enqueue(
              encoder.encode(
                'data: {"choices":[{"delta":{"content":"slow"},"finish_reason":null}]}\n\n',
              ),
            );
            setTimeout(() => {
              controller.enqueue(
                encoder.encode(
                  'data: {"choices":[{"delta":{"content":" stream"},"finish_reason":"stop"}]}\n\n',
                ),
              );
              controller.enqueue(encoder.encode("data: [DONE]\n\n"));
              controller.close();
            }, 30);
          },
        }),
        {
          status: 200,
          headers: {
            "Content-Type": "text/event-stream",
          },
        },
      );
    },
  });

  const request = createResolvedRequest();
  request.model.providerConfig = {
    baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
    apiKey: "mock-bailian-key",
    timeoutMs: 10,
  };

  const events = await collectEvents(provider.stream(request));

  assert.ok(capturedSignal);
  assert.equal(capturedSignal.aborted, false);
  assert.deepEqual(
    events.map((event) => event.type),
    ["content_delta", "content_delta", "done"],
  );
});

test("bailian provider does not use provider timeout as streamed generation timeout before headers", async () => {
  const encoder = new TextEncoder();
  let capturedSignal: AbortSignal | undefined;
  const provider = new BailianOpenAICompatibleProvider({
    fetchImplementation: async (_input, init) => {
      capturedSignal = init?.signal ?? undefined;
      await new Promise((resolve) => setTimeout(resolve, 30));
      return new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(
              encoder.encode(
                'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"name":"write_draft","arguments":"{\\"content\\":\\"slow draft\\"}"}}]},"finish_reason":"tool_calls"}]}\n\n',
              ),
            );
            controller.enqueue(encoder.encode("data: [DONE]\n\n"));
            controller.close();
          },
        }),
        {
          status: 200,
          headers: {
            "Content-Type": "text/event-stream",
          },
        },
      );
    },
  });

  const request = createResolvedRequest();
  request.model.providerConfig = {
    baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
    apiKey: "mock-bailian-key",
    timeoutMs: 10,
  };

  const events = await collectEvents(provider.stream(request));

  assert.ok(capturedSignal);
  assert.equal(capturedSignal.aborted, false);
  assert.deepEqual(events, [
    {
      type: "tool_call_delta",
      text: "slow draft",
      toolCallId: undefined,
      toolCallName: "write_draft",
      toolArgumentPath: "content",
      rawEvent:
        '{"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"name":"write_draft","arguments":"{\\"content\\":\\"slow draft\\"}"}}]},"finish_reason":"tool_calls"}]}',
    },
    {
      type: "tool_call",
      toolCall: {
        id: "kimi2.5_tool_0",
        name: "write_draft",
        input: {
          content: "slow draft",
        },
      },
      rawEvent:
        '{"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"name":"write_draft","arguments":"{\\"content\\":\\"slow draft\\"}"}}]},"finish_reason":"tool_calls"}]}',
    },
    { type: "done", finishReason: "tool_calls" },
  ]);
});

test("bailian provider extracts mapped tool argument deltas without raw json", async () => {
  const provider = new BailianOpenAICompatibleProvider({
    fetchImplementation: async () =>
      createSseResponse([
        'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"name":"write_draft","arguments":"{\\"content\\":\\"雨夜"}}]}}]}\n\n',
        'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"调查\\\\n继续\\"}"}}]},"finish_reason":"tool_calls"}]}\n\n',
        "data: [DONE]\n\n",
      ]),
  });

  const events = await collectEvents(provider.stream(createResolvedRequest()));

  assert.deepEqual(
    events
      .filter((event) => event.type === "tool_call_delta")
      .map((event) => event.text),
    ["雨夜", "调查\n继续"],
  );
  const toolCall = events.find((event) => event.type === "tool_call");
  assert.deepEqual(toolCall, {
    type: "tool_call",
    toolCall: {
      id: "kimi2.5_tool_0",
      name: "write_draft",
      input: {
        content: "雨夜调查\n继续",
      },
    },
    rawEvent:
      '{"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"调查\\\\n继续\\"}"}}]},"finish_reason":"tool_calls"}]}',
  });
});

test("bailian provider extracts import submit tool progress from readable fields only", async () => {
  const provider = new BailianOpenAICompatibleProvider({
    fetchImplementation: async () =>
      createSseResponse([
        'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"name":"submit_rolling_snapshot","arguments":"{\\"snapshot\\":\\"前二十章"}}]}}]}\n\n',
        'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"已压缩\\",\\"evidence\\":[\\"1..20\\"]}"}}]},"finish_reason":"tool_calls"}]}\n\n',
        "data: [DONE]\n\n",
      ]),
  });

  const events = await collectEvents(provider.stream(createResolvedRequest()));

  assert.deepEqual(
    events
      .filter((event) => event.type === "tool_call_delta")
      .map((event) => ({
        text: event.text,
        toolCallName: event.toolCallName,
        toolArgumentPath: event.toolArgumentPath,
      })),
    [
      {
        text: "前二十章",
        toolCallName: "submit_rolling_snapshot",
        toolArgumentPath: "snapshot",
      },
      {
        text: "已压缩",
        toolCallName: "submit_rolling_snapshot",
        toolArgumentPath: "snapshot",
      },
    ],
  );
  const toolCall = events.find((event) => event.type === "tool_call");
  assert.deepEqual(toolCall, {
    type: "tool_call",
    toolCall: {
      id: "kimi2.5_tool_0",
      name: "submit_rolling_snapshot",
      input: {
        snapshot: "前二十章已压缩",
        evidence: ["1..20"],
      },
    },
    rawEvent:
      '{"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"已压缩\\",\\"evidence\\":[\\"1..20\\"]}"}}]},"finish_reason":"tool_calls"}]}',
  });
});

test("bailian provider emits sanitized import object progress for known tools without string progress fields", async () => {
  const provider = new BailianOpenAICompatibleProvider({
    fetchImplementation: async () =>
      createSseResponse([
        'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"name":"submit_import_plan_update","arguments":"{\\"bookContract\\":{\\"storyPromise\\":\\"source only\\"}"}}]}}]}\n\n',
        'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":",\\"mainLine\\":{\\"summary\\":\\"continue\\"}}"}}]},"finish_reason":"tool_calls"}]}\n\n',
        "data: [DONE]\n\n",
      ]),
  });

  const events = await collectEvents(provider.stream(createResolvedRequest()));

  assert.deepEqual(
    events
      .filter((event) => event.type === "tool_call_delta")
      .map((event) => ({
        text: event.text,
        toolCallName: event.toolCallName,
        toolArgumentPath: event.toolArgumentPath,
      })),
    [
      {
        text: "bookContract storyPromise source only",
        toolCallName: "submit_import_plan_update",
        toolArgumentPath: undefined,
      },
      {
        text: "mainLine summary continue",
        toolCallName: "submit_import_plan_update",
        toolArgumentPath: undefined,
      },
    ],
  );
  const toolCall = events.find((event) => event.type === "tool_call");
  assert.deepEqual(toolCall, {
    type: "tool_call",
    toolCall: {
      id: "kimi2.5_tool_0",
      name: "submit_import_plan_update",
      input: {
        bookContract: { storyPromise: "source only" },
        mainLine: { summary: "continue" },
      },
    },
    rawEvent:
      '{"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":",\\"mainLine\\":{\\"summary\\":\\"continue\\"}}"}}]},"finish_reason":"tool_calls"}]}',
  });
});

test("bailian provider emits sanitized import array progress for chapter summaries", async () => {
  const provider = new BailianOpenAICompatibleProvider({
    fetchImplementation: async () =>
      createSseResponse([
        'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"name":"submit_chapter_summaries","arguments":"{\\"chapters\\":[{\\"chapterIndex\\":5,\\"summary\\":\\"new shelter found\\"}"}}]}}]}\n\n',
        'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"]}"}}]},"finish_reason":"tool_calls"}]}\n\n',
        "data: [DONE]\n\n",
      ]),
  });

  const events = await collectEvents(provider.stream(createResolvedRequest()));

  assert.deepEqual(
    events
      .filter((event) => event.type === "tool_call_delta")
      .map((event) => ({
        text: event.text,
        toolCallName: event.toolCallName,
        toolArgumentPath: event.toolArgumentPath,
      })),
    [
      {
        text: "chapters chapterIndex 5 summary new shelter found",
        toolCallName: "submit_chapter_summaries",
        toolArgumentPath: undefined,
      },
    ],
  );
  const toolCall = events.find((event) => event.type === "tool_call");
  assert.deepEqual(toolCall, {
    type: "tool_call",
    toolCall: {
      id: "kimi2.5_tool_0",
      name: "submit_chapter_summaries",
      input: {
        chapters: [{ chapterIndex: 5, summary: "new shelter found" }],
      },
    },
    rawEvent:
      '{"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"]}"}}]},"finish_reason":"tool_calls"}]}',
  });
});

test("streams use a 30-second idle timeout unless the request overrides it", () => {
  assert.equal(resolveStreamTimeouts(undefined).idleTimeoutMs, 30_000);
  assert.equal(resolveStreamTimeouts({ idle_timeout_ms: 60_000 }).idleTimeoutMs, 60_000);
});

test("bailian provider aborts streams that do not return headers before first-event timeout", async () => {
  const provider = new BailianOpenAICompatibleProvider({
    fetchImplementation: async (_input, init) => {
      await new Promise<void>((resolve, reject) => {
        const signal = init?.signal;
        const timer = setTimeout(resolve, 50);
        signal?.addEventListener("abort", () => {
          clearTimeout(timer);
          reject(signal.reason ?? new Error("aborted"));
        });
      });
      return createSseResponse(["data: [DONE]\n\n"]);
    },
  });

  await assert.rejects(
    async () =>
      collectEvents(
        provider.stream(
          createResolvedRequest({
            stream_options: {
              first_event_timeout_ms: 5,
            },
          }),
        ),
      ),
    (error: unknown) =>
      error instanceof Error &&
      "code" in error &&
      error.code === "LLM_PROVIDER_REQUEST_FAILED",
  );
});

test("bailian provider treats blank streamed tool call ids as missing", async () => {
  const provider = new BailianOpenAICompatibleProvider({
    fetchImplementation: async () =>
      createSseResponse([
        'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"","function":{"name":"read_draft","arguments":"{\\"limit\\":100}"}}]},"finish_reason":"tool_calls"}]}\n\n',
        "data: [DONE]\n\n",
      ]),
  });

  const events = await collectEvents(provider.stream(createResolvedRequest()));

  assert.deepEqual(events, [
    {
      type: "tool_call_delta",
      text: '{"limit":100}',
      toolCallId: undefined,
      toolCallName: "read_draft",
      toolArgumentPath: undefined,
      rawEvent:
        '{"choices":[{"delta":{"tool_calls":[{"index":0,"id":"","function":{"name":"read_draft","arguments":"{\\"limit\\":100}"}}]},"finish_reason":"tool_calls"}]}',
    },
    {
      type: "tool_call",
      toolCall: {
        id: "kimi2.5_tool_0",
        name: "read_draft",
        input: {
          limit: 100,
        },
      },
      rawEvent:
        '{"choices":[{"delta":{"tool_calls":[{"index":0,"id":"","function":{"name":"read_draft","arguments":"{\\"limit\\":100}"}}]},"finish_reason":"tool_calls"}]}',
    },
    { type: "done", finishReason: "tool_calls" },
  ]);
});

test("bailian provider does not overwrite a valid streamed tool call id with a later blank id", async () => {
  const provider = new BailianOpenAICompatibleProvider({
    fetchImplementation: async () =>
      createSseResponse([
        'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"tool-valid","function":{"name":"read_draft","arguments":"{\\"limit\\""}}]},"finish_reason":null}]}\n\n',
        'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"   ","function":{"arguments":":100}"}}]},"finish_reason":"tool_calls"}]}\n\n',
        "data: [DONE]\n\n",
      ]),
  });

  const events = await collectEvents(provider.stream(createResolvedRequest()));
  const toolCallEvent = events.find((event) => event.type === "tool_call");

  assert.ok(toolCallEvent);
  assert.equal(toolCallEvent.toolCall.id, "tool-valid");
  assert.deepEqual(toolCallEvent.toolCall.input, { limit: 100 });
});

test("bailian provider logs local provider request summary and tiny stream delta", async () => {
  const previousAppEnv = process.env.APP_ENV;
  process.env.APP_ENV = "local";
  const logger = new StructuredLogger("api", { emitToConsole: false });
  const longUserMessage = `${"a".repeat(205)} middle ${"z".repeat(205)}`;

  try {
    const provider = new BailianOpenAICompatibleProvider({
      logger,
      fetchImplementation: async () =>
        createSseResponse([
          'data: {"choices":[{"delta":{"content":"Hello"},"finish_reason":null}]}\n\n',
          "data: [DONE]\n\n",
        ]),
    });

    await collectEvents(
      provider.stream(
        {
          ...createResolvedRequest({
            enable_thinking: true,
            tools: [
              {
                type: "function",
                function: {
                  name: "ask_question",
                  description: "Ask one focused kickoff question.",
                  parameters: {
                    type: "object",
                    properties: {
                      question: { type: "string" },
                    },
                  },
                },
              },
            ],
          }),
          messages: [
            {
              role: "system",
              content: "You are helpful.",
            },
            {
              role: "user",
              content: longUserMessage,
            },
            {
              role: "assistant",
              toolCalls: [
                {
                  id: "tool_question_1",
                  name: "ask_question",
                  input: { question: "你想从哪里开始？" },
                },
              ],
            },
            {
              role: "tool",
              toolCallId: "tool_question_1",
              content: '{"selectedOption":"故乡/故土"}',
            },
          ],
        },
      ),
    );

    const requestLog = logger.records.find(
      (entry) => entry.message === "ai_novel local provider chat request started",
    );
    assert.ok(requestLog);
    assert.equal(requestLog.mode, "stream");
    assert.match(String(requestLog.url ?? ""), /chat\/completions$/);
    const bodySummary = requestLog.bodySummary as Record<string, unknown>;
    assert.equal(bodySummary.model, "kimi/kimi-k2.5");
    assert.equal(bodySummary.enableThinking, true);
    assert.equal(bodySummary.toolCount, 1);
    assert.equal(requestLog.modelKey, "kimi2.5");

    const systemPromptLog = logger.records.find(
      (entry) => entry.message === "ai_novel local provider system prompt",
    );
    assert.ok(systemPromptLog);
    assert.equal(systemPromptLog.level, "debug");
    assert.equal(systemPromptLog.mode, "stream");
    assert.equal(systemPromptLog.modelKey, "kimi2.5");
    assert.equal(systemPromptLog.providerModel, "kimi/kimi-k2.5");
    assert.equal(systemPromptLog.systemPromptCount, 1);
    assert.deepEqual(systemPromptLog.systemPrompts, ["You are helpful."]);
    assert.equal(
      (systemPromptLog.bodySummary as Record<string, unknown>).messageCount,
      4,
    );
    assert.deepEqual(systemPromptLog.chatContext, [
      `[1][user] [${longUserMessage.length}]${"a".repeat(200)}<<<=======>>>${"z".repeat(200)}`,
      '[2][assistant][ask_question] {"question":"你想从哪里开始？"}',
      '[3][tool][ask_question] {"selectedOption":"故乡/故土"}',
    ]);

    const toolsContextLog = logger.records.find(
      (entry) => entry.message === "ai_novel local provider tools context",
    );
    assert.ok(toolsContextLog);
    assert.equal(toolsContextLog.level, "debug");
    assert.equal(toolsContextLog.mode, undefined);
    assert.equal(toolsContextLog.url, undefined);
    assert.equal(toolsContextLog.modelKey, undefined);
    assert.equal(toolsContextLog.providerModel, undefined);
    assert.equal(toolsContextLog.toolCount, undefined);
    assert.equal(toolsContextLog.bodySummary, undefined);
    const toolsContext = toolsContextLog.toolsContext as Record<
      string,
      unknown
    >[];
    assert.equal(toolsContext[0]?.type, "function");
    const toolFunction = toolsContext[0]?.function as Record<string, unknown>;
    assert.equal(toolFunction.name, "ask_question");
    assert.equal(toolFunction.description, "Ask one focused kickoff question.");
    assert.deepEqual(
      ((toolFunction.parameters as Record<string, unknown>).properties as Record<
        string,
        unknown
      >).question,
      { type: "string" },
    );

    const chunkLog = logger.records.find(
      (entry) => entry.message === "ai_novel local provider stream delta",
    );
    assert.ok(chunkLog);
    assert.equal(chunkLog.preview, "[content +]Hello");
    assert.equal(chunkLog.modelKey, undefined);
    assert.equal(chunkLog.providerModel, undefined);
    assert.equal(chunkLog.chunkIndex, undefined);
    assert.equal(chunkLog.elapsedMs, undefined);
    assert.equal(chunkLog.kind, undefined);
    assert.equal(chunkLog.deltaLength, undefined);
  } finally {
    process.env.APP_ENV = previousAppEnv;
  }
});

test("bailian provider never logs raw reasoning delta previews", async () => {
  const previousAppEnv = process.env.APP_ENV;
  process.env.APP_ENV = "local";
  const logger = new StructuredLogger("api", { emitToConsole: false });
  const hiddenReasoning = "internal prompt prefix that must stay hidden";

  try {
    const provider = new BailianOpenAICompatibleProvider({
      logger,
      fetchImplementation: async () =>
        createSseResponse([
          `data: {"choices":[{"delta":{"reasoning_content":${JSON.stringify(hiddenReasoning)},"content":""},"finish_reason":null}]}\n\n`,
          "data: [DONE]\n\n",
        ]),
    });

    await collectEvents(provider.stream(createResolvedRequest()));

    const reasoningLog = logger.records.find(
      (entry) => entry.message === "ai_novel local provider stream delta" &&
        entry.kind === "reasoning_delta",
    );
    assert.ok(reasoningLog);
    assert.equal(reasoningLog.preview, undefined);
    assert.equal(reasoningLog.deltaLength, hiddenReasoning.length);
    assert.doesNotMatch(JSON.stringify(reasoningLog), /internal prompt prefix/);
  } finally {
    process.env.APP_ENV = previousAppEnv;
  }
});

test("bailian provider local request log uses the concrete model key", async () => {
  const previousAppEnv = process.env.APP_ENV;
  process.env.APP_ENV = "local";
  const logger = new StructuredLogger("api", { emitToConsole: false });

  try {
    const provider = new BailianOpenAICompatibleProvider({
      logger,
      fetchImplementation: async () =>
        createSseResponse([
          'data: {"choices":[{"delta":{"content":"Hello"},"finish_reason":null}]}\n\n',
          "data: [DONE]\n\n",
        ]),
    });

    await collectEvents(
      provider.stream({
        ...createResolvedRequest(),
        model: {
          provider: "bailian",
          modelKey: "qwen3.6-plus",
          resolvedModelKey: "qwen3.6-plus",
          providerModel: "qwen3.6-plus",
        },
      }),
    );

    const requestLog = logger.records.find(
      (entry) => entry.message === "ai_novel local provider chat request started",
    );
    assert.ok(requestLog);
    assert.equal(requestLog.modelKey, "qwen3.6-plus");
    assert.equal(requestLog.providerModel, "qwen3.6-plus");
  } finally {
    process.env.APP_ENV = previousAppEnv;
  }
});

test("bailian provider logs last stream event when stream fails mid-flight", async () => {
  const previousAppEnv = process.env.APP_ENV;
  process.env.APP_ENV = "local";
  const logger = new StructuredLogger("api", { emitToConsole: false });
  const encoder = new TextEncoder();

  try {
    const provider = new BailianOpenAICompatibleProvider({
      logger,
      fetchImplementation: async () =>
        new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(
                encoder.encode(
                  'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"name":"submit_chapter_summaries","arguments":"{\\"summaries\\":"}}]},"finish_reason":null}]}\n\n',
                ),
              );
              setTimeout(() => {
                controller.error(new Error("mock stream socket closed"));
              }, 0);
            },
          }),
          {
            status: 200,
            headers: { "Content-Type": "text/event-stream" },
          },
        ),
    });

    await assert.rejects(
      collectEvents(provider.stream(createResolvedRequest())),
      /mock stream socket closed/,
    );

    const failureLog = logger.records.find(
      (entry) => entry.message === "ai_novel local provider stream failed",
    );
    assert.ok(failureLog);
    assert.equal(failureLog.chunkCount, 1);
    assert.equal(failureLog.firstToolDeltaElapsedMs, failureLog.firstEventElapsedMs);
    assert.equal(failureLog.toolDeltaChars, 13);
    assert.equal(failureLog.errorName, "Error");
    assert.equal(failureLog.errorMessage, "mock stream socket closed");
    const lastStreamEvent = failureLog.lastStreamEvent as Record<string, unknown>;
    assert.equal(lastStreamEvent.kind, "tool_call_delta");
    assert.equal(lastStreamEvent.chunkIndex, 1);
    assert.equal(lastStreamEvent.toolCallName, "submit_chapter_summaries");
    assert.equal(lastStreamEvent.preview, '[tool +]{"summaries":');
  } finally {
    process.env.APP_ENV = previousAppEnv;
  }
});

test("bailian provider keeps local stream failure diagnostics request-scoped", async () => {
  const previousAppEnv = process.env.APP_ENV;
  process.env.APP_ENV = "local";
  const logger = new StructuredLogger("api", { emitToConsole: false });
  const encoder = new TextEncoder();
  let requestIndex = 0;
  let resolveControllerA:
    | ((controller: ReadableStreamDefaultController<Uint8Array>) => void)
    | undefined;
  let resolveControllerB:
    | ((controller: ReadableStreamDefaultController<Uint8Array>) => void)
    | undefined;
  const controllerAReady = new Promise<ReadableStreamDefaultController<Uint8Array>>(
    (resolve) => {
      resolveControllerA = resolve;
    },
  );
  const controllerBReady = new Promise<ReadableStreamDefaultController<Uint8Array>>(
    (resolve) => {
      resolveControllerB = resolve;
    },
  );

  try {
    const provider = new BailianOpenAICompatibleProvider({
      logger,
      fetchImplementation: async () => {
        const index = requestIndex;
        requestIndex += 1;
        return new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              if (index === 0) {
                resolveControllerA?.(controller);
              } else {
                resolveControllerB?.(controller);
              }
            },
          }),
          {
            status: 200,
            headers: { "Content-Type": "text/event-stream" },
          },
        );
      },
    });
    const requestA = createResolvedRequest();
    requestA.model.modelKey = "model-a";
    requestA.model.resolvedModelKey = "model-a";
    requestA.model.providerModel = "provider-a";
    const requestB = createResolvedRequest();
    requestB.model.modelKey = "model-b";
    requestB.model.resolvedModelKey = "model-b";
    requestB.model.providerModel = "provider-b";

    const streamA = collectEvents(provider.stream(requestA));
    const streamB = collectEvents(provider.stream(requestB));
    const [controllerA, controllerB] = await Promise.all([
      controllerAReady,
      controllerBReady,
    ]);

    controllerA.enqueue(
      encoder.encode(
        'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"name":"submit_chapter_summaries","arguments":"{\\"summaries\\":"}}]},"finish_reason":null}]}\n\n',
      ),
    );
    controllerB.enqueue(
      encoder.encode(
        'data: {"choices":[{"delta":{"content":"B content"},"finish_reason":null}]}\n\n',
      ),
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
    controllerA.error(new Error("stream A failed"));
    controllerB.enqueue(encoder.encode("data: [DONE]\n\n"));
    controllerB.close();

    await assert.rejects(streamA, /stream A failed/);
    await streamB;

    const failureLog = logger.records.find(
      (entry) => entry.message === "ai_novel local provider stream failed",
    );
    assert.ok(failureLog);
    assert.equal(failureLog.modelKey, "model-a");
    assert.equal(failureLog.providerModel, "provider-a");
    assert.equal(failureLog.chunkCount, 1);
    assert.equal(failureLog.errorMessage, "stream A failed");
    const lastStreamEvent = failureLog.lastStreamEvent as Record<string, unknown>;
    assert.equal(lastStreamEvent.modelKey, "model-a");
    assert.equal(lastStreamEvent.providerModel, "provider-a");
    assert.equal(lastStreamEvent.kind, "tool_call_delta");
    assert.equal(lastStreamEvent.preview, '[tool +]{"summaries":');
  } finally {
    process.env.APP_ENV = previousAppEnv;
  }
});

test("bailian provider labels unparsable local stream chunks as raw", async () => {
  const previousAppEnv = process.env.APP_ENV;
  process.env.APP_ENV = "local";
  const logger = new StructuredLogger("api", { emitToConsole: false });

  try {
    const provider = new BailianOpenAICompatibleProvider({
      logger,
      fetchImplementation: async () => createSseResponse(["data: not-json\n\n"]),
    });

    await assert.rejects(
      collectEvents(provider.stream(createResolvedRequest())),
      /Streaming chunk is not valid JSON/,
    );

    const invalidJsonLog = logger.records.find(
      (entry) =>
        entry.message === "ai_novel local provider stream event" &&
        entry.kind === "invalid_json",
    );
    assert.ok(invalidJsonLog);
    assert.equal(invalidJsonLog.preview, "[raw +]not-json");
    const failureLog = logger.records.find(
      (entry) => entry.message === "ai_novel local provider stream failed",
    );
    assert.ok(failureLog);
    const lastStreamEvent = failureLog.lastStreamEvent as Record<string, unknown>;
    assert.equal(lastStreamEvent.kind, "invalid_json");
    assert.equal(lastStreamEvent.preview, "[raw +]not-json");
  } finally {
    process.env.APP_ENV = previousAppEnv;
  }
});

test("bailian provider redacts local provider request body when requested", async () => {
  const previousAppEnv = process.env.APP_ENV;
  const previousFullBody = process.env.ZOOK_LOG_FULL_PROVIDER_BODY;
  process.env.APP_ENV = "local";
  process.env.ZOOK_LOG_FULL_PROVIDER_BODY = "1";
  const logger = new StructuredLogger("api", { emitToConsole: false });
  let capturedInit: RequestInit | undefined;

  try {
    const provider = new BailianOpenAICompatibleProvider({
      logger,
      fetchImplementation: async (_input, init) => {
        capturedInit = init;
        return createJsonResponse({
          id: "chatcmpl-redacted-log",
          choices: [
            {
              message: {
                content: '{"decision":"pass","category":"safe"}',
              },
              finish_reason: "stop",
            },
          ],
        });
      },
    });

    await provider.complete({
      ...createResolvedRequest({
        enable_thinking: false,
        zookLogBodyMode: "redacted",
      }),
      messages: [
        {
          role: "system",
          content: "moderation system prompt",
        },
        {
          role: "user",
          content: "very sensitive moderation sample",
        },
      ],
    });

    const providerBody = JSON.parse(String(capturedInit?.body)) as Record<
      string,
      unknown
    >;
    assert.equal(providerBody.zookLogBodyMode, undefined);
    assert.match(
      JSON.stringify(providerBody),
      /very sensitive moderation sample/,
    );

    const requestLog = logger.records.find(
      (entry) => entry.message === "ai_novel local provider chat request started",
    );
    assert.ok(requestLog);
    const logBodyText = JSON.stringify(requestLog.body);
    assert.doesNotMatch(logBodyText, /very sensitive moderation sample/);
    assert.doesNotMatch(logBodyText, /moderation system prompt/);
    assert.match(logBodyText, /contentHash/);
    assert.match(logBodyText, /contentLength/);
  } finally {
    process.env.APP_ENV = previousAppEnv;
    process.env.ZOOK_LOG_FULL_PROVIDER_BODY = previousFullBody;
  }
});

test("bailian provider turns HTTP failures into provider request errors", async () => {
  const provider = new BailianOpenAICompatibleProvider({
    fetchImplementation: async () =>
      createJsonResponse(
        {
          id: "chatcmpl-error-id",
          request_id: "provider-chat-request-id",
          error: {
            message: "upstream failed",
            code: "BadRequest",
          },
        },
        400,
      ),
  });

  await assert.rejects(
    async () => provider.complete(createResolvedRequest()),
    (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.ok("code" in error);
      assert.equal(error.code, "LLM_PROVIDER_REQUEST_FAILED");
      assert.ok("details" in error);
      assert.equal(
        (error.details as Record<string, unknown>).providerRequestId,
        "provider-chat-request-id",
      );
      return true;
    },
  );
});

test("bailian provider keeps provider request id on embedding HTTP failures", async () => {
  const provider = new BailianOpenAICompatibleProvider({
    fetchImplementation: async () =>
      createJsonResponse(
        {
          id: "embedding-error-id",
          request_id: "provider-embedding-request-id",
          error: {
            message: "embedding upstream failed",
            code: "BadRequest",
          },
        },
        400,
      ),
  });

  await assert.rejects(
    async () => provider.embed(createResolvedEmbeddingRequest()),
    (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.ok("code" in error);
      assert.equal(error.code, "LLM_PROVIDER_REQUEST_FAILED");
      assert.ok("details" in error);
      assert.equal(
        (error.details as Record<string, unknown>).providerRequestId,
        "provider-embedding-request-id",
      );
      return true;
    },
  );
});

test("bailian embedding data-inspection rejection is classified as content-sensitive", async () => {
  const provider = new BailianOpenAICompatibleProvider({
    fetchImplementation: async () => createJsonResponse({
      request_id: "embedding-inspection-id",
      error: {
        message: "data inspection failed",
        code: "DataInspectionFailed",
      },
    }, 400),
  });
  await assert.rejects(
    async () => provider.embed(createResolvedEmbeddingRequest()),
    (error: unknown) => {
      assert.ok(error instanceof Error && "code" in error);
      assert.equal(error.code, "LLM_PROVIDER_CONTENT_SENSITIVE");
      return true;
    },
  );
});

test("bailian provider sends the expected embedding request and parses the response", async () => {
  let capturedUrl: string | undefined;
  let capturedInit: RequestInit | undefined;
  const provider = new BailianOpenAICompatibleProvider({
    apiKey: "mock-bailian-key",
    fetchImplementation: async (input, init) => {
      capturedUrl = String(input);
      capturedInit = init;
      return createJsonResponse({
        id: "embd-test-id",
        data: [
          {
            index: 0,
            embedding: [0.12, -0.03, 0.44],
          },
        ],
        usage: {
          prompt_tokens: 8,
          total_tokens: 8,
        },
      });
    },
  });

  const result = await provider.embed(
    createResolvedEmbeddingRequest({
      encoding_format: "float",
    }),
  );

  assert.equal(
    capturedUrl,
    "https://dashscope.aliyuncs.com/compatible-mode/v1/embeddings",
  );
  assert.equal(capturedInit?.method, "POST");
  assert.equal(
    (capturedInit?.headers as Record<string, string>).Authorization,
    "Bearer mock-bailian-key",
  );
  const parsedBody = JSON.parse(String(capturedInit?.body)) as Record<
    string,
    unknown
  >;
  assert.equal(parsedBody.model, "text-embedding-v4");
  assert.equal(parsedBody.encoding_format, "float");
  assert.deepEqual(parsedBody.input, ["hello world"]);
  assert.equal(result.providerRequestId, "embd-test-id");
  assert.equal(result.vectors.length, 1);
  assert.deepEqual(result.usage, {
    promptTokens: 8,
    completionTokens: 0,
    totalTokens: 8,
  });
});

test("bailian provider rejects invalid SSE chunks", async () => {
  const provider = new BailianOpenAICompatibleProvider({
    fetchImplementation: async () =>
      createSseResponse(["data: not-json\n\n", "data: [DONE]\n\n"]),
  });

  await assert.rejects(
    async () => collectEvents(provider.stream(createResolvedRequest())),
    (error: unknown) =>
      error instanceof Error &&
      "code" in error &&
      error.code === "LLM_PROVIDER_RESPONSE_INVALID",
  );
});
