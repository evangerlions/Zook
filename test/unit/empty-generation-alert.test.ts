import test from "node:test";
import assert from "node:assert/strict";
import { generationAlerts, generationSender } from "../../src/services/empty-generation-alert.ts";

test("empty generations aggregate recovered events per model, always report failed retries", () => {
  let time = 0;
  const messages: string[] = [];
  const notify = generationAlerts(async text => messages.push(text), { warn() {}, error() {} }, () => time);
  const event = { model: "flash", provider: "a", sceneKey: "draft", recovered: true, reasoningTokens: 65536 };
  for (let i = 0; i < 4; i++) notify(event);
  notify({ ...event, model: "pro" });
  assert.equal(messages.length, 0);
  notify({ ...event, provider: "b" });
  notify(event);
  assert.equal(messages.length, 1);
  assert.match(messages[0], /5\+ in 5 min/);
  notify({ ...event, recovered: false });
  assert.match(messages[1], /Retry: failed/);
  time += 300001;
  notify(event);
  assert.equal(messages.length, 2);
});

test("missing CLI uses configured Zook bot, uncertain failures never double-send", async () => {
  const sent: string[] = [];
  const client = { send: async (text: string) => { sent.push(text); return { messageId: "1" }; } };
  const missing = generationSender(client, "test", async () => { throw Object.assign(new Error(), {code:"ENOENT"}); });
  await missing("warning", "id");
  const timeout = generationSender(client, "test", async () => { throw new Error("timeout"); });
  await assert.rejects(timeout("warning", "id"), /timeout/);
  assert.deepEqual(sent, ["warning"]);
});
