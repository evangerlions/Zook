-- Separate queue so deployment does not scan or rewrite zook_app_users.
CREATE TABLE IF NOT EXISTS zook_ainovel_pending_deletions (
  user_id text PRIMARY KEY,
  expires_at timestamptz NOT NULL,
  next_attempt_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS ainovel_pending_due
  ON zook_ainovel_pending_deletions(next_attempt_at, user_id);
