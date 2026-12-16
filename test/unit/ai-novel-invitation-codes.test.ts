import assert from "node:assert/strict";
import test from "node:test";
import { friendCodes, promotionCodes } from "../../src/modules/ai-novel/invitations/invitation-codes.ts";

test("friend codes try digits first and fall back after repeated collisions", () => {
  const candidates = [...friendCodes()];
  assert.equal(candidates.length, 24);
  for (const code of candidates.slice(0, 12)) assert.match(code, /^[0-9]{6}$/);
  for (const code of candidates.slice(12)) assert.match(code, /^(?=.*[A-Z])[A-Z0-9]{6}$/);
});

test("every promotion candidate includes a letter, including retries", () => {
  const candidates = [...promotionCodes()];
  assert.equal(candidates.length, 12);
  for (const code of candidates) assert.match(code, /^(?=.*[A-Z])[A-Z0-9]{6}$/);
});
