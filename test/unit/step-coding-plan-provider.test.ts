import assert from "node:assert/strict";
import test from "node:test";
import { createDefaultLlmConfig, createEmptyLlmProvider, serializeLlmDraft } from "../../apps/admin-web/app/lib/llm-config.ts";
import { resolveRuntimeLlmProviderKeys } from "../../src/application-llm-provider-keys.ts";
import type { ResolvedLLMCompletionRequest } from "../../src/services/llm-manager-types.ts";
import { isApplicationError } from "../../src/shared/errors.ts";
import { isRecord } from "../../src/services/bailian-openai-compatible-utils.ts";
import { StepCodingPlanProvider } from "../../src/services/step-coding-plan-provider.ts";

const baseUrl = "https://api.stepfun.com/step_plan/v1";
const model = {
  provider: "step-primary", adapterType: "step_coding_plan", providerModel: "deepseek-v4.1-flash",
  modelKey: "deepseek-v4-flash", resolvedModelKey: "deepseek-v4-flash",
};
const request: ResolvedLLMCompletionRequest = {
  model, messages: [{ role: "user", content: "OK" }], maxTokens: 512,
};

test("Step Plan uses existing chat models and PASSWORDS without adding an embedding provider", () => {
  const draft = createDefaultLlmConfig();
  draft.providers = [{ ...createEmptyLlmProvider(), type: model.adapterType, key: model.provider,
    label: "Step Coding Plan", baseUrl, apiKey: "{{zook.ps.step_coding_plan.api_key}}" }];
  const saved = serializeLlmDraft(draft).providers[0];
  assert.equal(saved.type, model.adapterType);
  assert.equal(saved.apiKey, draft.providers[0].apiKey);
  const keys = resolveRuntimeLlmProviderKeys({});
  assert.ok(keys.chat.has(model.adapterType));
  assert.ok(!keys.embedding.has(model.adapterType));
});

test("Step Plan uses subscription URL and route credentials, enforces low Flash effort and handles thinking flags", async () => {
  const provider = new StepCodingPlanProvider({ apiKey: "not-used", fetchImplementation: async (url, init) => {
    assert.equal(String(url), baseUrl + "/chat/completions");
    assert.equal(new Headers(init?.headers).get("authorization"), "Bearer route-test");
    const body = JSON.parse(String(init?.body));
    assert.equal(body.max_tokens, 512);
    for (const key of ["enable_thinking", "reasoning", "thinking", "thinking_budget"]) assert.ok(!(key in body));
    return Response.json({ choices: [{ message: {
      content: body.model, reasoning: body.reasoning_effort,
    }, finish_reason: "stop" }] });
  } });
  const cases: [string, Record<string, unknown>, string | undefined][] = [
    ...["step-5", "step-3.7-flash", "step-3.5-flash-2603", "step-3.5-flash", model.providerModel]
      .map((name): [string, Record<string, unknown>, string] => [name, {}, "low"]),
    [model.providerModel, { enable_thinking: false }, "none"],
    [model.providerModel, { thinking: { type: "disabled" } }, "none"],
    ["step-5", { enable_thinking: false }, "low"],
    [model.providerModel, { reasoning: { effort: "high" } }, "low"],
    [model.providerModel, { reasoning_effort: "max" }, "low"],
    ["future-model", {}, undefined],
  ];
  for (const [providerModel, providerOptions, effort] of cases) {
    const result = await provider.complete({ ...request, providerOptions, model: {
      ...model, providerModel, providerConfig: { baseUrl, apiKey: "route-test", timeoutMs: 30000 },
    } });
    assert.equal(result.provider, model.provider);
    assert.equal(result.modelKey, model.modelKey);
    assert.equal(result.text, providerModel);
    assert.equal(result.reasoningText, effort);
  }
});

test("Step Plan SSE separates reasoning, tool calls, and usage and requires the end marker", async () => {
  const tools = [{ type: "function", function: { name: "save", parameters: { type: "object" } } }];
  let done = true;
  const provider = new StepCodingPlanProvider({ apiKey: "fixture", fetchImplementation: async (url, init) => {
    assert.equal(String(url), baseUrl + "/chat/completions");
    const body = JSON.parse(String(init?.body));
    assert.equal(body.stream_options.include_usage, true);
    assert.deepEqual(body.tools, tools);
    assert.equal(body.reasoning_effort, "low");
    const events = [
      { choices: [{ delta: { reasoning: "planning" } }] },
      { choices: [{ delta: { content: "ready" } }] },
      { choices: [{ delta: { tool_calls: [{ index: 0, id: "t1", type: "function", function: { name: "save", arguments: "{}" } }] } }] },
      { choices: [{ delta: {}, finish_reason: "tool_calls" }] },
      { choices: [], usage: { prompt_tokens: 6, completion_tokens: 5, total_tokens: 11 } },
    ];
    const sse = events.map(e => "data: " + JSON.stringify(e) + "\n\n").join("");
    return new Response(sse + (done ? "data: [DONE]\n\n" : ""), { headers: { "Content-Type": "text/event-stream" } });
  } });
  const stream = () => Array.fromAsync(provider.stream({ ...request, providerOptions: { tools } }));
  const events = await stream();
  assert.deepEqual(events.filter(e => e.type !== "tool_call_delta").map(e => e.type),
    ["reasoning_delta", "content_delta", "tool_call", "usage", "done"]);
  assert.equal(events.find(e => e.type === "tool_call")?.toolCall.name, "save");
  assert.equal(events.find(e => e.type === "usage")?.usage.totalTokens, 11);
  done = false;
  await assert.rejects(stream, { code: "LLM_PROVIDER_RESPONSE_INVALID" });
});

test("Step Plan reports upstream auth and quota errors without a pay-as-you-go retry", async () => {
  const calls: string[] = [];
  for (const status of [401, 429]) {
    const provider = new StepCodingPlanProvider({ apiKey: "fixture", fetchImplementation: async (url) => {
      calls.push(String(url));
      return Response.json({ error: { message: "unavailable" } }, { status });
    } });
    await assert.rejects(provider.complete(request), (err: unknown) => {
      assert.ok(isApplicationError(err) && isRecord(err.details));
      assert.equal(err.code, "LLM_PROVIDER_REQUEST_FAILED");
      assert.equal(err.details.provider, "step_coding_plan");
      assert.equal(err.details.statusCode, status);
      return true;
    });
  }
  assert.deepEqual(calls, Array(2).fill(baseUrl + "/chat/completions"));
});
