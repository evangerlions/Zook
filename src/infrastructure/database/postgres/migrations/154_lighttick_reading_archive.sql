-- 154_lighttick_reading_archive.sql
-- 文章归档：读过的、收错的、暂时不想读的可以先收起，不删除数据。
-- 纯增量：归档只是标记时间，取消归档置空；删除仍是显式 DELETE。

ALTER TABLE zook_lighttick_reading_articles
  ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS zook_lighttick_reading_articles_archive_idx
  ON zook_lighttick_reading_articles(app_id, user_id, archived_at);
