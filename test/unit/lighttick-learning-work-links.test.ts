import assert from "node:assert/strict";
import test from "node:test";
import { learningWorkResultRef, learningWorkRetryRef } from "../../src/modules/lighttick/learning/learning-work-links.ts";

const base = {
  id: "work-abc123",
  routeId: "plan-route1",
  kind: "route_draft" as const,
  status: "succeeded" as "succeeded" | "failed" | "running" | "queued" | "cancelled",
  input: {} as Record<string, any>,
  adopted: undefined as Record<string, any> | undefined,
};

test("未采纳的课程大纲草案指向草案采纳面板，采纳后才指向课程详情", () => {
  assert.deepEqual(learningWorkResultRef(base), {
    path: "/grow/learning?outline_work=work-abc123",
    label: "审阅课程大纲",
  });
  assert.deepEqual(learningWorkResultRef({ ...base, adopted: { route_id: "plan-route1" } }), {
    path: "/grow/learning?route=plan-route1",
    label: "查看课程大纲",
  });
});

test("已存在课程的大纲改进与课节结果指向课程；失败任务给重试链接，未成功不给结果链接", () => {
  assert.deepEqual(learningWorkResultRef({ ...base, kind: "route_refine" }), {
    path: "/grow/learning?route=plan-route1",
    label: "查看课程大纲",
  });
  assert.deepEqual(learningWorkResultRef({ ...base, kind: "lesson_draft", input: { number: 3 } }), {
    path: "/grow/learning?route=plan-route1&lesson=3",
    label: "查看课节内容",
  });
  assert.equal(learningWorkResultRef({ ...base, kind: "lesson_draft", input: {} }), null);
  assert.equal(learningWorkResultRef({ ...base, status: "running" }), null);
  assert.equal(learningWorkResultRef({ ...base, status: "failed" }), null);
  assert.equal(learningWorkResultRef({ ...base, kind: "file_ingest" }), null);

  assert.equal(learningWorkRetryRef(base), null);
  assert.deepEqual(learningWorkRetryRef({ ...base, status: "failed" }), {
    path: "/grow/learning?create=course&route=plan-route1&retry=work-abc123",
    label: "调整需求并重试",
  });
});

test("失败的课节任务重试回到课程对应课次的内容面板，而不是空白的创建课程页", () => {
  assert.deepEqual(learningWorkRetryRef({ ...base, kind: "lesson_draft", status: "failed", input: { number: 1 } }), {
    path: "/grow/learning?route=plan-route1&lesson=1&retry=work-abc123",
    label: "调整需求并重试",
  });
  assert.deepEqual(learningWorkRetryRef({ ...base, kind: "lesson_draft", status: "failed", input: {} }), {
    path: "/grow/learning?route=plan-route1&retry=work-abc123",
    label: "调整需求并重试",
  });
});