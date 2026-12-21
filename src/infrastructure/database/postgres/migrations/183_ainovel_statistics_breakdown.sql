ALTER TABLE zook_ai_novel_statistics_snapshots
  ADD COLUMN IF NOT EXISTS writing_detail jsonb;

-- Existing tokens remain unattributed. Never infer their source or hour.
ALTER TABLE zook_ai_novel_daily_statistics
  ADD COLUMN IF NOT EXISTS chat_tokens bigint NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS embedding_tokens bigint NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS hourly_tokens jsonb NOT NULL DEFAULT '{}';
