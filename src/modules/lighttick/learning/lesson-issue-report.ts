import type { LightTickOwner } from "../lighttick.types.ts";
import type { NativeLearningService } from "./native-learning.service.ts";
import type {
  LessonIssueKind,
  LessonIssueLocation,
  LessonIssueReportRecord,
} from "./native-learning.types.ts";
import {
  digest,
  fail,
  identity,
  keys,
  text,
  version,
} from "./native-learning.validation.ts";

/**
 * 课节报错收件箱（AINovel 借鉴批次 2：逐条问责 + 纠错闭环）。
 *
 * 发布态课节的正文段、练习、参考分析、反馈结果每处可提交一条纠错记录；
 * 记录按 content_version 冻结归属，改版不追溯迁移。不做模型调用、不做自动判责：
 * 这里只负责把「哪里错了、错在哪」原样、可追溯地收下来。
 */

const LOCATIONS: readonly LessonIssueLocation[] = [
  "lesson_body",
  "exercise",
  "reference_analysis",
  "feedback",
  "other",
];
const KINDS: readonly LessonIssueKind[] = [
  "answer_key",
  "factual_error",
  "instruction",
  "format",
  "other",
];
/** 同一课节报错人数达到该阈值即标「待复核」——留给人工/管理端复核的弱信号，不是自动判责。 */
export const LESSON_ISSUE_REVIEW_THRESHOLD = 3;

export class LessonIssueReportService {
  constructor(readonly native: NativeLearningService) {}

  private data(row: LessonIssueReportRecord) {
    return {
      report_id: row.reportId,
      lesson_id: row.lessonId,
      content_version: row.contentVersion,
      location: row.location,
      kind: row.kind,
      message: row.message,
      quote: row.quote,
      status: row.status,
      created_at: row.createdAt,
    };
  }

  async read(o: LightTickOwner, lessonId: string, contentVersion: string) {
    identity(lessonId, "lesson-");
    const v = version(contentVersion);
    return this.native.repository.transaction(o, async () => {
      await this.native.publication(o, lessonId, v);
      const rows = await this.native.repository.listLessonIssueReports(o, lessonId, v);
      const reporters = await this.native.repository.countLessonIssueReporters(o.appId, lessonId);
      return {
        reports: rows.map(row => this.data(row)),
        lesson_needs_review: reporters >= LESSON_ISSUE_REVIEW_THRESHOLD,
      };
    });
  }

  async submit(
    o: LightTickOwner,
    lessonId: string,
    b: Record<string, unknown>,
    key: string,
    authorize: () => Promise<void>,
  ) {
    identity(lessonId, "lesson-");
    keys(b, ["content_version", "location", "kind", "message", "quote"]);
    const contentVersion = version(b.content_version),
      location = text(b.location, 32, true) as LessonIssueLocation,
      kind = text(b.kind, 32, true) as LessonIssueKind,
      message = text(b.message, 2000, true),
      quote = b.quote === undefined ? "" : text(b.quote, 400, false);
    if (!LOCATIONS.includes(location))
      fail(422, "Unknown issue location.");
    if (!KINDS.includes(kind))
      fail(422, "Unknown issue kind.");
    // report_id 由去重键派生：同人同处同文重复提交自然落到同一主键，幂等且无需第二套去重。
    const reportId =
      "issue-" + digest([o.appId, o.userId, lessonId, contentVersion, location, kind, message]).slice(0, 24);
    return this.native.command(
      o,
      key,
      "lesson-issue-report",
      reportId,
      b,
      async () => {
        await this.native.publication(o, lessonId, contentVersion);
        const stored = await this.native.repository.insertLessonIssueReport({
          ...o,
          reportId,
          lessonId,
          contentVersion,
          location,
          kind,
          message,
          quote,
          status: "open",
          createdAt: this.native.clock().toISOString(),
        });
        return this.data(stored);
      },
      authorize,
    );
  }

  async updateStatus(
    o: LightTickOwner,
    lessonId: string,
    reportId: string,
    b: Record<string, unknown>,
    key: string,
    authorize: () => Promise<void>,
  ) {
    identity(lessonId, "lesson-");
    identity(reportId, "issue-");
    keys(b, ["status"]);
    const status = text(b.status, 16, true);
    if (status !== "open" && status !== "resolved")
      fail(422, "Issue status must be open or resolved.");
    return this.native.command(
      o,
      key,
      "lesson-issue-report-status",
      reportId,
      b,
      async () => {
        const row = await this.native.repository.getLessonIssueReport(o, reportId);
        if (!row || row.lessonId !== lessonId)
          fail(404, "Issue report was not found.");
        await this.native.repository.updateLessonIssueReportStatus(o, reportId, status);
        return this.data({ ...row, status });
      },
      authorize,
    );
  }
}
