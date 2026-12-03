import assert from "node:assert/strict";
import test from "node:test";
import { AiNovelRequestConcurrency } from "../../src/modules/ai-novel/credits/ai-novel-request-concurrency.ts";
import { inBillingEnvironment } from "../../src/modules/billing/billing-environment.ts";

test("admission is limited per account and release requires the matching request", () => {
  const limiter = new AiNovelRequestConcurrency();
  for (const id of ["a", "b", "c", "d", "e", "f"]) {
    assert.equal(limiter.tryAcquire("u", id, id), true);
  }
  assert.equal(limiter.tryAcquire("u", "g", "g"), false);
  assert.equal(limiter.tryAcquire("v", "a", "a"), true);
  limiter.release("u", "a", "wrong");
  assert.equal(limiter.tryAcquire("u", "g", "g"), false);
  limiter.release("u", "a", "a");
  assert.equal(limiter.tryAcquire("u", "g", "g"), true);
  assert.equal(limiter.tryAcquire("u", "g", "g"), false);
});

test("cold import batches and standard requests have independent limits", () => {
  const limiter = new AiNovelRequestConcurrency();
  for (const id of ["cold1", "cold2", "cold3", "cold4"]) {
    assert.equal(limiter.tryAcquire("u", id, id, 4), true);
  }
  for (const id of ["a", "b", "c", "d", "e", "f"]) {
    assert.equal(limiter.tryAcquire("u", id, id), true);
  }
  assert.equal(limiter.tryAcquire("u", "cold5", "cold5", 4), false);
  assert.equal(limiter.tryAcquire("u", "g", "g"), false);
});

test("billing environments and fresh application instances have independent state", () => {
  const limiter = new AiNovelRequestConcurrency();
  for (const id of ["a", "b", "c"]) assert.equal(limiter.tryAcquire("u", id, id), true);
  assert.equal(inBillingEnvironment("sandbox", () => limiter.tryAcquire("u", "a", "a")), true);
  assert.equal(new AiNovelRequestConcurrency().tryAcquire("u", "a", "a"), true);
});
