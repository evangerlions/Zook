CREATE TABLE IF NOT EXISTS zook_lighttick_cases (
  id text PRIMARY KEY,
  app_id text NOT NULL CHECK (app_id = 'lighttick'),
  user_id text NOT NULL,
  revision integer NOT NULL CHECK (revision > 0),
  payload jsonb NOT NULL
);
CREATE INDEX IF NOT EXISTS lighttick_cases_owner ON zook_lighttick_cases (app_id, user_id, id DESC);
CREATE INDEX IF NOT EXISTS lighttick_cases_discovery ON zook_lighttick_cases (id DESC)
  WHERE payload#>>'{published,visibility}' = 'discoverable';

CREATE TABLE IF NOT EXISTS zook_lighttick_case_versions (
  case_id text NOT NULL REFERENCES zook_lighttick_cases (id) ON DELETE CASCADE,
  version integer NOT NULL CHECK (version > 0),
  snapshot jsonb NOT NULL,
  PRIMARY KEY (case_id, version)
);

CREATE TABLE IF NOT EXISTS zook_lighttick_case_enrollments (
  id text NOT NULL,
  app_id text NOT NULL CHECK (app_id = 'lighttick'),
  user_id text NOT NULL,
  case_id text NOT NULL,
  case_version integer NOT NULL CHECK (case_version > 0),
  payload jsonb NOT NULL,
  PRIMARY KEY (app_id, user_id, id),
  UNIQUE (app_id, user_id, case_id, case_version)
);
