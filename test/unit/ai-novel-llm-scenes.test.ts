import assert from "node:assert/strict";
import test from "node:test";

import { AI_NOVEL_CHAT_SCENE_KEYS, resolveAiNovelChatScene } from "../../src/modules/ai-novel/ai-novel-llm-scenes.ts";

test("every AI Novel chat scene reserves enough completion budget for thinking and output", () => {
  assert.ok(AI_NOVEL_CHAT_SCENE_KEYS.length > 0);
  for (const sceneKey of AI_NOVEL_CHAT_SCENE_KEYS) {
    assert.equal(resolveAiNovelChatScene(sceneKey).defaultMaxTokens, 65_536, sceneKey);
  }
});
