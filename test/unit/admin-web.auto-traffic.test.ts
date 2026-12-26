import assert from "node:assert/strict";
import test from "node:test";

import { transferAutoTraffic } from "../../apps/admin-web/app/lib/ai-novel-auto-traffic.ts";
import { normalizeAiNovelModelSelectionAdminInput } from "../../src/modules/ai-novel/ai-novel-model-selection-config.ts";
import { selectAiNovelChatModelKey } from "../../src/modules/ai-novel/ai-novel-model-weight-selection.ts";

const flash = "deepseek-v4-flash";
const step = "step-5";
const mini = "minimax-m3.1-flash";
const initial = [{ modelKey: "off", weight: 0 }, { modelKey: flash, weight: 100 }];

test("two transfers produce 70/15/15 through the actual Auto selector and preserve disabled rows", () => {
  const first = transferAutoTraffic(initial, flash, step, 15)!;
  const pool = transferAutoTraffic(first, flash, mini, 15)!;
  assert.equal(initial[1].weight, 100);
  assert.equal(first[1].weight, 85);
  assert.deepEqual(pool.map(item => item.weight), [0, 70, 15, 15]);
  const config = normalizeAiNovelModelSelectionAdminInput({ schemaVersion: 1, chat: { default: pool } });
  const hits = new Map<string, number>();
  for (let i = 0; i < 10000; i++) {
    const key = selectAiNovelChatModelKey(config, undefined, () => (i + 0.5) / 10000);
    hits.set(key, (hits.get(key) ?? 0) + 1);
  }
  assert.deepEqual([...hits], [[flash, 7000], [step, 1500], [mini, 1500]]);
  const health = new Map([[step, { available: false, healthScore: 100 }]]);
  assert.equal(selectAiNovelChatModelKey(config, undefined, () => 0.84, health), mini);
});

test("transfers to existing models use hundredths and never reorder or duplicate them", () => {
  const moved = transferAutoTraffic(initial, flash, "off", 0.29)!;
  assert.deepEqual(moved.map(item => item.weight), [0.29, 99.71]);
  assert.deepEqual(transferAutoTraffic(moved, "off", flash, 0.29), initial);
  for (const amount of [NaN, Infinity, 0, -1, 100.01, 0.001]) {
    assert.equal(transferAutoTraffic(initial, flash, step, amount), null);
  }
  assert.equal(transferAutoTraffic(initial, flash, flash, 1), null);
  assert.equal(transferAutoTraffic(initial, "missing", step, 1), null);
});
