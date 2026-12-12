CREATE TABLE IF NOT EXISTS zook_lighttick_managed_archives (
  app_id text NOT NULL,
  user_id text NOT NULL,
  id uuid NOT NULL,
  source text NOT NULL,
  destination text NOT NULL,
  payload text,
  wrapped_key jsonb NOT NULL,
  due_at timestamptz NOT NULL DEFAULT now(),
  attempts integer NOT NULL DEFAULT 0,
  lease uuid,
  lease_until timestamptz,
  PRIMARY KEY (app_id, user_id, id),
  UNIQUE (app_id, user_id, destination, source)
);

CREATE INDEX IF NOT EXISTS zook_lighttick_managed_archives_due
  ON zook_lighttick_managed_archives (destination, due_at, lease_until)
  WHERE payload IS NOT NULL;
