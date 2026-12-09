-- migration: 160  # 段号
-- owner: 教练线    # 占用者（课节质量：报错收件箱）
-- depends: 085    # zook_lighttick_lesson_publications 建表
-- purpose: AINovel 借鉴批次 2（课节报错收件箱）。发布态课节的正文段/练习/参考分析/
--          反馈结果每处可提交一条纠错记录；report_id 由去重键
--          (user, lesson, version, location, kind, message) 派生，
--          重复提交天然落在同一主键上（INSERT ON CONFLICT DO NOTHING），
--          既满足幂等又不做第二套去重逻辑。
--          跨用户索引支撑「同课节报错人数 ≥ 阈值 → 标待复核」的聚合查询。
--          回退只需删表（无其他表引用）。

CREATE TABLE IF NOT EXISTS zook_lighttick_lesson_issue_reports (
  app_id TEXT NOT NULL CHECK(app_id='lighttick'),
  user_id TEXT NOT NULL,
  report_id TEXT NOT NULL CHECK(report_id ~ '^issue-[a-f0-9]{24}$'),
  lesson_id TEXT NOT NULL,
  content_version TEXT NOT NULL CHECK(content_version ~ '^[a-f0-9]{64}$'),
  location TEXT NOT NULL CHECK(location IN ('lesson_body','exercise','reference_analysis','feedback','other')),
  kind TEXT NOT NULL CHECK(kind IN ('answer_key','factual_error','instruction','format','other')),
  message TEXT NOT NULL CHECK(char_length(message) BETWEEN 1 AND 2000),
  quote TEXT NOT NULL DEFAULT '' CHECK(char_length(quote) <= 400),
  status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open','resolved')),
  created_at TIMESTAMPTZ NOT NULL,
  PRIMARY KEY(app_id,user_id,report_id),
  FOREIGN KEY(app_id,user_id,lesson_id,content_version)
    REFERENCES zook_lighttick_lesson_publications(app_id,user_id,lesson_id,content_version)
);

-- 用户读自己在某课节某版本的报错（收件箱回看）。
CREATE INDEX IF NOT EXISTS zook_lighttick_lesson_issue_reports_by_lesson
  ON zook_lighttick_lesson_issue_reports (app_id,user_id,lesson_id,content_version);

-- 跨用户聚合：同课节报错人数达到阈值即标「待复核」。
CREATE INDEX IF NOT EXISTS zook_lighttick_lesson_issue_reports_cross_user
  ON zook_lighttick_lesson_issue_reports (app_id,lesson_id);
