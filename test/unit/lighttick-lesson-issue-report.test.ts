import assert from "node:assert/strict";
import test from "node:test";
import { InMemoryLightTickRepository } from "../../src/testing/in-memory-lighttick-repository.ts";
import { NativeLearningService } from "../../src/modules/lighttick/learning/native-learning.service.ts";
import {
  LessonIssueReportService,
  LESSON_ISSUE_REVIEW_THRESHOLD,
} from "../../src/modules/lighttick/learning/lesson-issue-report.ts";
import { teachingPadding } from "../support/lesson-draft-fixture.ts";

/**
 * 课节报错收件箱（AINovel 借鉴批次 2）：
 * 提交幂等（同键重放与同文去重都只留一条）、状态可开可关、
 * 跨用户报错人数达到阈值才标「待复核」——弱信号留给复核，不做自动判责。
 */

const blueprint = { number: 1, topic: "First steps", goal: "goal", minutes: 15, kind: "lesson" as const };
const content = [
  "## 引导问题\n为什么要分开说？",
  "## 回忆检查\n1. 什么算可核对的事实？",
  "## 概念\n结论要建立在可核对的事实上。",
  "## 示范\n先列事实，再下判断。",
  "## 边界\n不把未知说成已确认。",
  "## 练习\n写一句进度说明。完成标准：含一条已核实事实。",
  "## 迁移任务\n换个场景再写一次。",
  `## 展开\n${teachingPadding(520)}`,
  "---",
  "## 参考分析\n只有已核对的事项可以作为确定依据。",
  "## 自查\n每条依据是否有对象？",
  "## 记忆提示\n事实与判断分开。",
].join("\n\n");

const authorize = async () => {};

async function setup(repo: InMemoryLightTickRepository, userId: string) {
  const owner = { appId: "lighttick" as const, userId };
  const native = new NativeLearningService(repo, true);
  await native.saveCollection(owner, "issue-course", { title: "Learn", archived: false, base_revision: 0 }, "issue-collection");
  await native.publish(
    owner,
    "lesson-issue-1",
    { base_revision: 0, collection_id: "issue-course", number: 1, title: "First steps", content, references: "", source_url: "" },
    "issue-publish",
    undefined,
    { routeId: "issue-course", number: 1, blueprint },
  );
  const published = await native.publication(owner, "lesson-issue-1");
  return { owner, native, inbox: new LessonIssueReportService(native), version: published.publication.contentVersion };
}

const body = (version: string, overrides: Record<string, unknown> = {}) => ({
  content_version: version,
  location: "exercise",
  kind: "answer_key",
  message: "练习答案与参考分析对不上。",
  quote: "完成标准：含一条已核实事实。",
  ...overrides,
});

test("an issue report is stored once and read back with the lesson review flag off", async () => {
  const f = await setup(new InMemoryLightTickRepository(), "issue-owner");
  const saved = await f.inbox.submit(f.owner, "lesson-issue-1", body(f.version), "issue-submit-1", authorize);
  assert.equal(saved.report_id.slice(0, 6), "issue-");
  assert.equal(saved.status, "open");
  const inbox = await f.inbox.read(f.owner, "lesson-issue-1", f.version);
  assert.equal(inbox.reports.length, 1);
  assert.equal(inbox.reports[0].message, "练习答案与参考分析对不上。");
  assert.equal(inbox.lesson_needs_review, false);
});

test("the same idempotency key and the same dedupe key both keep a single record", async () => {
  const f = await setup(new InMemoryLightTickRepository(), "issue-owner");
  const first = await f.inbox.submit(f.owner, "lesson-issue-1", body(f.version), "issue-submit-1", authorize);
  const replay = await f.inbox.submit(f.owner, "lesson-issue-1", body(f.version), "issue-submit-1", authorize);
  assert.deepEqual(replay, first, "same key replays the same record");
  const retry = await f.inbox.submit(f.owner, "lesson-issue-1", body(f.version), "issue-submit-2", authorize);
  assert.equal(retry.report_id, first.report_id, "same content collapses onto one report id");
  assert.equal((await f.inbox.read(f.owner, "lesson-issue-1", f.version)).reports.length, 1);
});

test("distinct messages and locations are separate reports", async () => {
  const f = await setup(new InMemoryLightTickRepository(), "issue-owner");
  await f.inbox.submit(f.owner, "lesson-issue-1", body(f.version), "issue-submit-1", authorize);
  await f.inbox.submit(f.owner, "lesson-issue-1", body(f.version, { kind: "factual_error", message: "示例人物编造。" }), "issue-submit-2", authorize);
  await f.inbox.submit(f.owner, "lesson-issue-1", body(f.version, { location: "lesson_body", message: "概念段表述有误。" }), "issue-submit-3", authorize);
  assert.equal((await f.inbox.read(f.owner, "lesson-issue-1", f.version)).reports.length, 3);
});

test("the lesson review flag turns on only at the distinct-reporter threshold", async () => {
  const repo = new InMemoryLightTickRepository();
  const users = ["issue-a", "issue-b", "issue-c"];
  const sessions = [];
  for (const userId of users) sessions.push(await setup(repo, userId));
  for (const f of sessions.slice(0, LESSON_ISSUE_REVIEW_THRESHOLD - 1))
    await f.inbox.submit(f.owner, "lesson-issue-1", body(f.version), "issue-submit-" + f.owner.userId, authorize);
  assert.equal((await sessions[0]!.inbox.read(sessions[0]!.owner, "lesson-issue-1", sessions[0]!.version)).lesson_needs_review, false);
  await sessions[LESSON_ISSUE_REVIEW_THRESHOLD - 1]!.inbox.submit(
    sessions[LESSON_ISSUE_REVIEW_THRESHOLD - 1]!.owner, "lesson-issue-1", body(sessions[LESSON_ISSUE_REVIEW_THRESHOLD - 1]!.version),
    "issue-submit-threshold", authorize);
  assert.equal((await sessions[0]!.inbox.read(sessions[0]!.owner, "lesson-issue-1", sessions[0]!.version)).lesson_needs_review, true);
  // 同一用户的多条报错不重复计人。
  await sessions[0]!.inbox.submit(sessions[0]!.owner, "lesson-issue-1", body(sessions[0]!.version, { message: "另一处也错了。" }), "issue-submit-more", authorize);
  const inbox = await sessions[0]!.inbox.read(sessions[0]!.owner, "lesson-issue-1", sessions[0]!.version);
  assert.equal(inbox.reports.length, 2);
  assert.equal(inbox.lesson_needs_review, true);
});

test("a report can be resolved and opened again", async () => {
  const f = await setup(new InMemoryLightTickRepository(), "issue-owner");
  const saved = await f.inbox.submit(f.owner, "lesson-issue-1", body(f.version), "issue-submit-1", authorize);
  const resolved = await f.inbox.updateStatus(f.owner, "lesson-issue-1", saved.report_id, { status: "resolved" }, "issue-status-1", authorize);
  assert.equal(resolved.status, "resolved");
  const reopened = await f.inbox.updateStatus(f.owner, "lesson-issue-1", saved.report_id, { status: "open" }, "issue-status-2", authorize);
  assert.equal(reopened.status, "open");
  await assert.rejects(
    f.inbox.updateStatus(f.owner, "lesson-issue-1", "issue-" + "0".repeat(24), { status: "resolved" }, "issue-status-3", authorize),
    (error: any) => error.statusCode === 404,
  );
  await assert.rejects(
    f.inbox.updateStatus(f.owner, "lesson-issue-1", saved.report_id, { status: "bogus" }, "issue-status-4", authorize),
    (error: any) => error.statusCode === 422,
  );
});

test("reports validate location, kind and unpublished versions", async () => {
  const f = await setup(new InMemoryLightTickRepository(), "issue-owner");
  await assert.rejects(
    f.inbox.submit(f.owner, "lesson-issue-1", body(f.version, { location: "somewhere" }), "issue-submit-1", authorize),
    (error: any) => error.statusCode === 422 && /location/.test(error.message),
  );
  await assert.rejects(
    f.inbox.submit(f.owner, "lesson-issue-1", body(f.version, { kind: "vibes" }), "issue-submit-2", authorize),
    (error: any) => error.statusCode === 422 && /kind/.test(error.message),
  );
  await assert.rejects(
    f.inbox.submit(f.owner, "lesson-issue-1", body("f".repeat(64)), "issue-submit-3", authorize),
    (error: any) => error.statusCode === 404,
  );
});
