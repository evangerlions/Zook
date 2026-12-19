CREATE TABLE IF NOT EXISTS zook_ainovel_sync_accounts (
  owner text PRIMARY KEY, local_only boolean NOT NULL DEFAULT false,
  mode_version integer NOT NULL DEFAULT 0, agreement text, agreed_at timestamptz,
  seq bigint NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS zook_ainovel_sync_books (
  owner text NOT NULL REFERENCES zook_ainovel_sync_accounts ON DELETE CASCADE,
  book text NOT NULL, generation integer NOT NULL DEFAULT 1,
  active boolean NOT NULL DEFAULT true, PRIMARY KEY(owner,book)
);
CREATE TABLE IF NOT EXISTS zook_ainovel_sync_changes (
  owner text NOT NULL REFERENCES zook_ainovel_sync_accounts ON DELETE CASCADE,
  seq bigint NOT NULL, book text NOT NULL, generation integer NOT NULL,
  object_id text NOT NULL, op text NOT NULL, data jsonb NOT NULL,
  PRIMARY KEY(owner,seq), UNIQUE(owner,op),
  FOREIGN KEY(owner,book) REFERENCES zook_ainovel_sync_books(owner,book) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS ainovel_sync_current ON zook_ainovel_sync_changes(owner,book,generation,object_id,seq DESC);
CREATE INDEX IF NOT EXISTS ainovel_sync_book_head ON zook_ainovel_sync_changes(owner,book,seq DESC);
CREATE TABLE IF NOT EXISTS zook_ainovel_sync_receipts (
  owner text NOT NULL REFERENCES zook_ainovel_sync_accounts ON DELETE CASCADE,
  op text NOT NULL, fingerprint text NOT NULL, result jsonb NOT NULL, PRIMARY KEY(owner,op)
);

ALTER TABLE zook_ainovel_sync_books ADD COLUMN IF NOT EXISTS expires_at timestamptz;
CREATE INDEX IF NOT EXISTS ainovel_sync_expiry ON zook_ainovel_sync_books(expires_at) WHERE expires_at IS NOT NULL;

CREATE TABLE IF NOT EXISTS zook_ainovel_sync_dialogues (
  owner text NOT NULL REFERENCES zook_ainovel_sync_accounts ON DELETE CASCADE,
  seq bigserial PRIMARY KEY, topic text NOT NULL, book text, generation integer NOT NULL,
  selected boolean NOT NULL DEFAULT true, turn text NOT NULL, reset_id text, snapshot jsonb NOT NULL,
  completed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(owner,topic,generation,turn)
);
CREATE INDEX IF NOT EXISTS ainovel_sync_dialogues_head ON zook_ainovel_sync_dialogues(owner,topic,seq DESC);

CREATE TABLE IF NOT EXISTS zook_ainovel_sync_turns (
  owner text NOT NULL REFERENCES zook_ainovel_sync_accounts ON DELETE CASCADE,
  topic text NOT NULL, generation integer NOT NULL, terminal text NOT NULL,
  completed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(owner,topic,generation,terminal)
);
