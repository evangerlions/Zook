import assert from "node:assert/strict";
import test from "node:test";
import { mergeActualDurationSource, taskProgressCommandOf } from "../../src/modules/lighttick/lighttick-task-progress-command.ts";

// G5a 计时来源：来源归并与写入解析的纯语义。
test("duration sources merge with timer over manual over estimate, legacy stays unknown until a classified write", () => {
  assert.equal(mergeActualDurationSource(undefined, undefined), undefined, "无标注历史数据保持未知（读取侧归来源未知）");
  assert.equal(mergeActualDurationSource(undefined, "manual"), "manual", "历史数据上的新标注写入直接生效");
  assert.equal(mergeActualDurationSource("manual", undefined), "manual", "没有新写入保持原来源");
  assert.equal(mergeActualDurationSource("estimate", "manual"), "manual", "实测类优先于预估");
  assert.equal(mergeActualDurationSource("manual", "timer"), "timer", "计时优先于手填");
  assert.equal(mergeActualDurationSource("timer", "manual"), "timer", "混合写入取来源强度最高者，不降级");
  assert.equal(mergeActualDurationSource("timer", "estimate"), "timer");
  assert.equal(mergeActualDurationSource("estimate", "estimate"), "estimate");
});

test("record_partial accepts duration_source and rejects unknown values or extra fields", () => {
  const parsed = taskProgressCommandOf({ action: "record_partial", base_version: 1, outcome: "ok", actual_minutes: 30, duration_source: "timer" });
  assert.equal(parsed.action, "record_partial");
  assert.equal(parsed.actualMinutes, 30);
  assert.equal(parsed.durationSource, "timer");
  const defaulted = taskProgressCommandOf({ action: "record_partial", base_version: 1, outcome: "ok", actual_minutes: 30 });
  assert.equal(defaulted.durationSource, undefined, "缺省来源由写入层按手填归类");
  assert.throws(() => taskProgressCommandOf({ action: "record_partial", base_version: 1, outcome: "ok", actual_minutes: 30, duration_source: "unknown" }),
    /REQ_FIELD_INVALID|invalid/, "unknown 只用于读取，不允许写入");
  assert.throws(() => taskProgressCommandOf({ action: "record_partial", base_version: 1, outcome: "ok", bogus: 1 }),
    /REQ_FIELD_INVALID|invalid/, "字段集合仍受合同约束");
});
