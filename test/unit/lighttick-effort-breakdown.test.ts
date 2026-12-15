import test from "node:test";
import assert from "node:assert/strict";
import {
  applyActualDelta,
  breakdownTotal,
  effortSplits,
  normalizeBreakdown,
} from "../../src/modules/lighttick/lighttick-effort-breakdown.ts";

test("G5b 旧账（无分账记录）整笔归「来源未知」，不归预估也不归实测", () => {
  assert.deepEqual(normalizeBreakdown(undefined, 30), { unknown: 30 });
  assert.deepEqual(normalizeBreakdown({}, 12), { unknown: 12 });
  assert.equal(normalizeBreakdown(undefined, undefined), undefined);
  assert.equal(normalizeBreakdown({ timer: 5 }, 0), undefined);
});

test("分账总和恒等实际合计：漂移差额归 unknown 兜底", () => {
  assert.deepEqual(normalizeBreakdown({ timer: 10, manual: 5 }, 15), { timer: 10, manual: 5 });
  assert.deepEqual(normalizeBreakdown({ timer: 10 }, 15), { timer: 10, unknown: 5 });
  assert.deepEqual(normalizeBreakdown({ timer: 10, unknown: 2 }, 8), { timer: 8, unknown: 0 }, "超额先减非实测桶，总和恒等且不为负");
});

test("增量按写入来源落桶：手填与计时混合可还原（G5b 核心）", () => {
  let split = applyActualDelta(undefined, "manual", 20, 20);
  assert.deepEqual(split, { manual: 20 });
  split = applyActualDelta(split, "timer", 10, 30);
  assert.deepEqual(split, { manual: 20, timer: 10 });
  assert.equal(breakdownTotal(split), 30, "手填 20＋计时 10 可分账还原，不再整体错标");
});

test("按预估记（estimate 来源）单列，不进实际记录桶", () => {
  const split = applyActualDelta({ manual: 5 }, "estimate", 15, 20);
  assert.deepEqual(split, { manual: 5, estimate: 15 });
  const view = effortSplits(split, 20);
  assert.equal(view.timerMinutes + view.manualMinutes + view.unknownMinutes, 5, "实际记录不含按预估记");
  assert.equal(view.carriedEstimateMinutes, 15, "按预估记单列");
});

test("总量口径改小时按来源回减，不足从其他桶匀平且不为负", () => {
  const split = applyActualDelta({ manual: 20, timer: 10 }, "manual", -25, 5);
  assert.equal(breakdownTotal(split), 5);
  assert.equal(split.manual, 0);
  assert.ok((split.timer ?? 0) >= 0 && (split.unknown ?? 0) >= 0 && (split.estimate ?? 0) >= 0);
});

test("delta 为 0 或缺省只做归一化，不改变既有分账", () => {
  const split = applyActualDelta({ timer: 10 }, "manual", 0, 10);
  assert.deepEqual(split, { timer: 10 });
  assert.deepEqual(effortSplits(undefined, 30), {
    timerMinutes: 0, manualMinutes: 0, unknownMinutes: 30, carriedEstimateMinutes: 0,
  });
});
