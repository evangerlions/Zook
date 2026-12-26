import test from "node:test";
import assert from "node:assert/strict";
import { LLMManager, type LLMProvider, type LLMStreamEvent } from "../../src/services/llm-manager.ts";

const exhausted = { promptTokens: 10, completionTokens: 65536, reasoningTokens: 65535, totalTokens: 65546 };
const ok = { promptTokens: 10, completionTokens: 5, totalTokens: 15 };
const request = { modelKey: "kimi2.5", sceneKey: "write_turn", maxTokens: 65536,
  messages: [{ role: "user" as const, content: "test" }] };

for (const mode of ["stream", "completeViaStream", "complete"] as const) {
  test(mode + " retries reasoning exhaustion once and only bills delivered output", async () => {
    let calls = 0;
    const billed: unknown[] = [];
    const provider: LLMProvider = {
      async complete(input) {
        const first = ++calls === 1;
        if (!first) assert.equal(input.providerOptions?.enable_thinking, false);
        return { provider: "bailian", modelKey: "kimi2.5", providerModel: "test",
          text: first ? "" : "ok", usage: first ? exhausted : ok, finishReason: first ? "length" : "stop" };
      },
      async *stream(input): AsyncIterable<LLMStreamEvent> {
        const result = await this.complete(input);
        if (result.text) yield { type: "content_delta", text: result.text };
        yield { type: "usage", usage: result.usage! };
        yield { type: "done", finishReason: result.finishReason };
      },
    };
    const manager = new LLMManager({ bailian: provider });
    const input = { ...request, onUsageFinalized: async (record: { completionTokens?: number }) => {
      billed.push(record.completionTokens);
    } };
    if (mode === "stream") {
      const events = [];
      for await (const e of manager.stream(input)) events.push(e.type);
      assert.deepEqual(events, ["content_delta", "usage", "done"]);
    } else assert.equal((await manager[mode](input)).text, "ok");
    assert.equal(calls, 2);
    assert.deepEqual(billed, [5]);
  });
}

for (const kind of ["empty", "partial", "tool", "filtered"]) {
  test("stream guard " + kind, async () => {
    let calls = 0;
    const manager = new LLMManager({ bailian: {
      async complete() { throw Error(); },
      async *stream(): AsyncIterable<LLMStreamEvent> {
        calls++;
        if (kind === "partial") yield { type: "content_delta", text: "valid" };
        if (kind === "tool") yield { type: "tool_call_delta", text: "{}" };
        yield { type: "usage", usage: exhausted };
        yield { type: "done", finishReason: kind === "filtered" ? "content_filter" : "length" };
      },
    } });
    const drain = async () => { for await (const _ of manager.stream(request)) {} };
    if (kind === "empty") await assert.rejects(drain, /Empty generation/);
    else await drain();
    assert.equal(calls, kind === "empty" ? 2 : 1);
  });
}
