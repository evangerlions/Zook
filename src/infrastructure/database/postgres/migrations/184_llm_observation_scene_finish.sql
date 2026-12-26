ALTER TABLE zook_llm_call_observations
  ADD COLUMN IF NOT EXISTS scene_key TEXT,
  ADD COLUMN IF NOT EXISTS finish_reason TEXT;
