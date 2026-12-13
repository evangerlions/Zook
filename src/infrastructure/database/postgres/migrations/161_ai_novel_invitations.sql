CREATE TABLE zook_ai_novel_invite_codes (
  environment text NOT NULL,
  user_id text NOT NULL REFERENCES zook_users(id) ON DELETE CASCADE,
  code text NOT NULL,
  tasks integer NOT NULL DEFAULT 0,
  prompt_dismissed boolean NOT NULL DEFAULT false,
  PRIMARY KEY (environment, user_id),
  UNIQUE (environment, code)
);

CREATE TABLE zook_ai_novel_invite_redemptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  environment text NOT NULL,
  invitee text NOT NULL REFERENCES zook_users(id) ON DELETE CASCADE,
  inviter text REFERENCES zook_users(id) ON DELETE SET NULL,
  redeemed_at timestamptz NOT NULL DEFAULT now(),
  qualified_at timestamptz,
  UNIQUE (environment, invitee),
  CHECK (invitee <> inviter)
);

CREATE TABLE zook_ai_novel_invite_grants (
  environment text NOT NULL,
  id text NOT NULL,
  source_user text REFERENCES zook_users(id) ON DELETE SET NULL,
  recipient text NOT NULL REFERENCES zook_users(id) ON DELETE CASCADE,
  points bigint NOT NULL CHECK (points > 0),
  kind text NOT NULL CHECK (kind IN ('starter', 'invite', 'chapter', 'milestone')),
  milestone integer,
  delivered_at timestamptz,
  PRIMARY KEY (environment, id)
);

CREATE INDEX zook_ai_novel_invite_grants_recipient
  ON zook_ai_novel_invite_grants (environment, recipient);
CREATE INDEX zook_ai_novel_invite_grants_pending_source
  ON zook_ai_novel_invite_grants (environment, source_user) WHERE delivered_at IS NULL;
