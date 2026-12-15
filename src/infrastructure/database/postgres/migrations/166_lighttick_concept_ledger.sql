-- migration: 166
-- owner: 教练线    # 概念账本 + 复习调度（AINovel 借鉴批次 4）
-- depends: 129    # zook_lighttick_lesson_design（发布态 design 冻结）
-- purpose: v2 §4.2 四表。概念按 digest(route_id, primary_concept) 得稳定 concept_id，
--          课节改标题即视为新概念：旧状态原样保留但不再被调度（course_concept 不可变，
--          新概念走新行）。掌握状态机（§8）：untouched →(提交练习) practiced →
--          (独立且达标) independent；needs_review 只由「到期未复习／再测失败」触发，
--          不撤销已确认的「学完」事实（completed 存于 native_learning_private，不动）。
--          复习阶梯固定 1→3→7→16→35 天（§8.2），不上 FSRS。
--          回退只需删表（无其他表引用）。

-- 课程概念快照：一行一个概念，创建后不可变（definition/first_lesson 等按创建时冻结）。
CREATE TABLE IF NOT EXISTS zook_lighttick_course_concept (
  app_id TEXT NOT NULL CHECK(app_id='lighttick'),
  user_id TEXT NOT NULL,
  route_id TEXT NOT NULL CHECK(route_id ~ '^plan-[a-zA-Z0-9-]{1,75}$'),
  concept_id TEXT NOT NULL CHECK(concept_id ~ '^con-[a-f0-9]{40}$'),
  version INTEGER NOT NULL CHECK(version >= 1),
  name TEXT NOT NULL CHECK(char_length(name) BETWEEN 2 AND 200),
  definition TEXT NOT NULL DEFAULT '' CHECK(char_length(definition) <= 1200),
  first_lesson INTEGER NOT NULL CHECK(first_lesson BETWEEN 1 AND 364),
  objective_ids JSONB NOT NULL DEFAULT '[]',
  source_lesson_id TEXT NOT NULL CHECK(source_lesson_id ~ '^lesson-[a-z0-9-]{1,120}$'),
  content_version TEXT NOT NULL CHECK(content_version ~ '^[a-f0-9]{64}$'),
  created_at TIMESTAMPTZ NOT NULL,
  PRIMARY KEY(app_id,user_id,route_id,concept_id)
);

-- 概握状态：练过／独立通过／待复习 三态由 level 派生（界面不出现百分比）。
CREATE TABLE IF NOT EXISTS zook_lighttick_concept_state (
  app_id TEXT NOT NULL CHECK(app_id='lighttick'),
  user_id TEXT NOT NULL,
  route_id TEXT NOT NULL,
  concept_id TEXT NOT NULL CHECK(concept_id ~ '^con-[a-f0-9]{40}$'),
  level TEXT NOT NULL CHECK(level IN ('untouched','practiced','independent','needs_review')),
  independence TEXT NOT NULL CHECK(independence IN ('independent','assisted','unverified')),
  last_result TEXT CHECK(last_result IN ('meets_standard','needs_revision','insufficient_evidence')),
  last_practiced_at TIMESTAMPTZ,
  exposure_count INTEGER NOT NULL DEFAULT 0 CHECK(exposure_count >= 0),
  next_review_at TEXT CHECK(next_review_at ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'),
  interval_step INTEGER NOT NULL DEFAULT 0 CHECK(interval_step BETWEEN 0 AND 4),
  updated_at TIMESTAMPTZ NOT NULL,
  PRIMARY KEY(app_id,user_id,route_id,concept_id)
);

-- 复习队列：每个概念至多一行（当前待复习安排），到期时间由固定阶梯推进。
CREATE TABLE IF NOT EXISTS zook_lighttick_review_queue (
  app_id TEXT NOT NULL CHECK(app_id='lighttick'),
  user_id TEXT NOT NULL,
  route_id TEXT NOT NULL,
  concept_id TEXT NOT NULL CHECK(concept_id ~ '^con-[a-f0-9]{40}$'),
  due_on TEXT NOT NULL CHECK(due_on ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'),
  source_lesson INTEGER NOT NULL CHECK(source_lesson BETWEEN 1 AND 364),
  source_content_version TEXT NOT NULL CHECK(source_content_version ~ '^[a-f0-9]{64}$'),
  reason TEXT NOT NULL CHECK(reason IN ('scheduled','retest_failed')),
  updated_at TIMESTAMPTZ NOT NULL,
  PRIMARY KEY(app_id,user_id,route_id,concept_id)
);

-- 课节项目：read/demo/practice/check 四粒度，随 (lesson_id, content_version) 冻结。
CREATE TABLE IF NOT EXISTS zook_lighttick_lesson_item (
  app_id TEXT NOT NULL CHECK(app_id='lighttick'),
  user_id TEXT NOT NULL,
  lesson_id TEXT NOT NULL CHECK(lesson_id ~ '^lesson-[a-z0-9-]{1,120}$'),
  content_version TEXT NOT NULL CHECK(content_version ~ '^[a-f0-9]{64}$'),
  item_id TEXT NOT NULL CHECK(char_length(item_id) BETWEEN 1 AND 64),
  kind TEXT NOT NULL CHECK(kind IN ('read','demo','practice','check')),
  objective_id TEXT NOT NULL DEFAULT '' CHECK(objective_id ~ '^$|^obj-[a-f0-9]{40}$'),
  minutes INTEGER NOT NULL DEFAULT 0 CHECK(minutes BETWEEN 0 AND 1440),
  payload JSONB NOT NULL DEFAULT '{}',
  created_at TIMESTAMPTZ NOT NULL,
  PRIMARY KEY(app_id,user_id,lesson_id,content_version,item_id)
);
