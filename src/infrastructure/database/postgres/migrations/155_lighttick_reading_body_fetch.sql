-- 站内阅读：记录正文是什么时候从原站抓回来的。
-- 只加列，不回填：已有全文可能是人工粘贴的，冒充「抓取时间」不诚实。
ALTER TABLE zook_lighttick_reading_articles
  ADD COLUMN IF NOT EXISTS body_fetched_at TIMESTAMPTZ;
