ALTER TABLE zook_lighttick_reading_articles
  ADD COLUMN IF NOT EXISTS body_markdown TEXT;
