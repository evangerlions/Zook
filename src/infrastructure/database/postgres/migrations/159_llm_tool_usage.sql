CREATE TABLE zook_llm_tool_usage (
  app_id text NOT NULL,
  event_id text NOT NULL,
  scene_key text NOT NULL,
  tool_name text NOT NULL,
  skill_name text,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (app_id, event_id)
);

CREATE INDEX zook_llm_tool_usage_app_recorded_at_idx
  ON zook_llm_tool_usage (app_id, recorded_at);
