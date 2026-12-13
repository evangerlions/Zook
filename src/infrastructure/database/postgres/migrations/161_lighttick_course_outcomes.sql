-- migration: 161  # 段号
-- owner: 教练线    # 占用者（课程目标先行：目标草案与逐项确认）
-- depends: 085    # zook_lighttick_lesson_publications 建表（课程域同库）
-- purpose: AINovel 借鉴批次 3（目标先行 + 对话式目标澄清）。每门课程（route）
--          一份目标草案：2–5 条 Bloom 双维标注的可观察结果，逐条拆成提问
--          确认（adopt/edit/drop），答案按序落 answers JSONB 作 transcript；
--          全部答完 status=confirmed，才允许生成大纲（未确认目标不生成大纲）。
--          F5：课数由目标范围决定，weeks×sessions 只约束容量；目标装不下整条
--          缩范围（scoped_out 在大纲文档里留痕），不缩标题。
--          回退只需删表（无其他表引用）。

CREATE TABLE IF NOT EXISTS zook_lighttick_course_outcomes (
  app_id TEXT NOT NULL CHECK(app_id='lighttick'),
  user_id TEXT NOT NULL,
  route_id TEXT NOT NULL CHECK(route_id ~ '^plan-[a-zA-Z0-9-]{1,75}$'),
  revision INTEGER NOT NULL CHECK(revision >= 1),
  audience TEXT NOT NULL DEFAULT '' CHECK(char_length(audience) <= 500),
  prerequisites TEXT NOT NULL DEFAULT '' CHECK(char_length(prerequisites) <= 1000),
  outcomes JSONB NOT NULL,
  answers JSONB NOT NULL DEFAULT '[]',
  status TEXT NOT NULL CHECK(status IN ('draft','confirmed')),
  created_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL,
  confirmed_at TIMESTAMPTZ,
  PRIMARY KEY(app_id,user_id,route_id)
);
