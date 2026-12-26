import assert from "node:assert/strict";
import test from "node:test";
import { OpenRouterOpenAICompatibleProvider } from "../../src/services/openrouter-openai-compatible-provider.ts";
import type { ResolvedLLMCompletionRequest } from "../../src/services/llm-manager.ts";
import { buildLlmSmokeChatRequest } from "../../src/services/llm-smoke-chat-request.ts";

function createRequest(providerModel = "deepseek/deepseek-v4-flash-0731"): ResolvedLLMCompletionRequest {
  return {
    model: {
      provider: "openrouter",
      modelKey: "deepseek-v4-flash",
      resolvedModelKey: "deepseek-v4-flash",
      providerModel,
      openRouter: { provider: { order: ["deepinfra", "gmicloud", "siliconflow"], allow_fallbacks: true } },
    },
    messages: [{ role: "user", content: "OK" }],
    maxTokens: 32768,
    providerOptions: {
      enable_thinking: true,
      tools: [{ type: "function", function: { name: "lookup", parameters: { type: "object" } } }],
      tool_choice: "auto",
    },
  };
}

for (const mode of ["complete", "stream"] as const) {
  async function captureBody(request: ResolvedLLMCompletionRequest) {
    let body: Record<string, unknown> = {};
    const provider = new OpenRouterOpenAICompatibleProvider({
      apiKey: "test-key",
      fetchImplementation: async (_input, init) => {
        body = JSON.parse(String(init?.body));
        if (mode === "stream") {
          return new Response('data: {"choices":[{"delta":{"content":"OK"}}]}\n\ndata: [DONE]\n\n', {
            headers: { "Content-Type": "text/event-stream" },
          });
        }
        return new Response(JSON.stringify({ choices: [{ message: { content: "OK" }, finish_reason: "stop" }] }));
      },
    });
    if (mode === "complete") await provider.complete(request);
    else for await (const _event of provider.stream(request)) { /* consume */ }
    return body;
  }

  test(`OpenRouter ${mode} prefers stable Flash providers with unrestricted fallbacks`, async () => {
    const request = createRequest();
    const before = structuredClone(request);
    const body = await captureBody(request);
    assert.deepEqual(body.provider, {
      order: ["deepinfra", "gmicloud", "siliconflow"],
      allow_fallbacks: true,
    });
    assert.deepEqual(body.tools, request.providerOptions?.tools);
    assert.equal(body.tool_choice, "auto");
    assert.deepEqual(body.reasoning, { enabled: true, effort: "low" });
    assert.equal(body.max_tokens, 32768);
    assert.equal(body.model, request.model.providerModel);
    assert.deepEqual(request, before);
  });

  test(`OpenRouter ${mode} defaults supported routes to low`, async () => {
    for (const [model, supportsLow] of [
      ["deepseek/deepseek-v4.1-flash-1017", true],
      ["unknown/model", false],
    ] as const) {
      const request = createRequest(model);
      request.model.provider = "backup";
      request.model.adapterType = "openrouter";
      const body = await captureBody(request);
      assert.deepEqual(body.reasoning, supportsLow ? { enabled: true, effort: "low" } : undefined);
      assert.deepEqual(body.tools, request.providerOptions.tools);
    }
  });

  test(`OpenRouter ${mode} maps thinking disabled to reasoning`, async () => {
    const request = createRequest();
    request.providerOptions = { ...request.providerOptions, enable_thinking: false, zookLogBodyMode: "suppress" };
    request.messages.push({ role: "assistant", content: "previous answer" });
    const body = await captureBody(request);
    assert.deepEqual(body.reasoning, { enabled: false });
    assert.equal(body.enable_thinking, undefined);
    assert.equal("reasoning_content" in (body.messages as Array<Record<string, unknown>>)[1]!, false);
  });

  test(`OpenRouter ${mode} disables reasoning for a required cold submit`, async () => {
    const request = createRequest("deepseek/deepseek-v4.1-flash-1017");
    request.providerOptions = { ...request.providerOptions, enable_thinking: false, tool_choice: "required" };
    const body = await captureBody(request);
    assert.deepEqual(body.reasoning, { enabled: false });
    assert.equal(body.enable_thinking, undefined);
    assert.equal(body.tool_choice, "required");
  });

  test(`OpenRouter ${mode} maps segmentation thinking enabled and preserves DeepSeek tool history`, async () => {
    const request = createRequest();
    request.providerOptions = { ...request.providerOptions, zookLogBodyMode: "suppress" };
    request.messages = [
      { role: "user", content: "find chapters" },
      { role: "assistant", content: "", reasoningContent: "prior reasoning", toolCalls: [{ id: "call_1", name: "lookup", input: {} }] },
      { role: "tool", content: "result", toolCallId: "call_1" },
      { role: "assistant", content: "earlier answer without reasoning" },
    ];
    const before = structuredClone(request);
    const body = await captureBody(request);
    assert.deepEqual(body.reasoning, { enabled: true, effort: "low" });
    assert.equal(body.enable_thinking, undefined);
    const messages = body.messages as Array<Record<string, unknown>>;
    assert.equal(messages[1]?.reasoning_content, "prior reasoning");
    assert.equal(messages[3]?.reasoning_content, "");
    assert.deepEqual(request, before);
  });

  test(`OpenRouter ${mode} preserves legacy thinking option outside segmentation`, async () => {
    const request = createRequest();
    request.providerOptions = { ...request.providerOptions, enable_thinking: false };
    const body = await captureBody(request);
    assert.equal(body.enable_thinking, false);
    assert.equal(body.reasoning, undefined);
  });

  test(`OpenRouter ${mode} uses low instead of a competing Flash budget when segmentation enables thinking`, async () => {
    const request = createRequest();
    request.providerOptions = { ...request.providerOptions, enable_thinking: true,
      reasoning: { max_tokens: 2048, enabled: false }, zookLogBodyMode: "suppress" };
    const body = await captureBody(request);
    assert.deepEqual(body.reasoning, { enabled: true, effort: "low" });
    const other = createRequest("moonshotai/kimi-k3.1-pro");
    other.model.resolvedModelKey = "kimi-k3.1-pro";
    other.providerOptions = request.providerOptions;
    assert.deepEqual((await captureBody(other)).reasoning, { max_tokens: 2048, enabled: true });
    assert.equal(body.enable_thinking, undefined);
  });

  test(`OpenRouter ${mode} makes saved route policy authoritative, including an empty policy`, async () => {
    for (const policy of [{}, { order: ["gmicloud"], allow_fallbacks: false }]) {
      const request = createRequest();
      request.model.openRouter = { provider: policy };
      request.providerOptions = { ...request.providerOptions, provider: { order: ["relace"] } };
      const body = await captureBody(request);
      assert.deepEqual(body.provider, policy);
    }
  });

  test(`OpenRouter ${mode} applies routing to the shared smoke and circuit probe request`, async () => {
    const route = {
      provider: "openrouter", providerModel: "deepseek/deepseek-v4-flash-0731", enabled: true, weight: 100,
      openRouter: { provider: { order: ["deepinfra", "gmicloud", "siliconflow"], allow_fallbacks: true } },
    };
    const request = buildLlmSmokeChatRequest({
      provider: {
        key: "openrouter", label: "OpenRouter", enabled: true,
        baseUrl: "https://openrouter.ai/api/v1", apiKey: "test-key", timeoutMs: 30000,
      },
      model: { key: "deepseek-v4-flash", label: "Flash", kind: "chat", strategy: "fixed", routes: [route] },
      route,
    }, "representative");
    const body = await captureBody(request);
    assert.deepEqual(body.provider, {
      order: ["deepinfra", "gmicloud", "siliconflow"], allow_fallbacks: true,
    });
    assert.equal(body.max_tokens, 2048);
    assert.deepEqual(request.providerOptions, {});
  });

  test(`OpenRouter ${mode} does not inject a hardcoded policy without route config`, async () => {
    for (const model of ["deepseek/deepseek-v4-flash-0731", "deepseek/deepseek-v4-pro-0813", "openrouter/free"]) {
      const request = createRequest(model);
      delete request.model.openRouter;
      const body = await captureBody(request);
      assert.equal(body.provider, undefined);
    }
  });
}
