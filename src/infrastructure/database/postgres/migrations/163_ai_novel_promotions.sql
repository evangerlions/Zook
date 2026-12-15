-- Both kinds reserve codes through the existing unique (environment, code) key.
ALTER TABLE zook_ai_novel_invite_codes
  DROP CONSTRAINT zook_ai_novel_invite_codes_pkey,
  ALTER COLUMN user_id DROP NOT NULL,
  ADD UNIQUE (environment, user_id),
  ADD COLUMN created_at timestamptz,
  ADD COLUMN created_by text,
  ADD COLUMN note text,
  ADD COLUMN max_uses integer CHECK (max_uses > 0),
  ADD COLUMN points bigint CHECK (points > 0),
  ADD COLUMN uses integer NOT NULL DEFAULT 0 CHECK (uses >= 0 AND uses <= max_uses),
  ADD COLUMN revoked_at timestamptz,
  ADD COLUMN revoked_by text,
  ADD CONSTRAINT check_invite_owner CHECK (
    (user_id IS NOT NULL AND max_uses IS NULL AND points IS NULL)
    OR (user_id IS NULL AND max_uses IS NOT NULL AND points IS NOT NULL AND created_by IS NOT NULL)
  );
ALTER TABLE zook_ai_novel_invite_codes ALTER COLUMN created_at SET DEFAULT now();

CREATE TABLE zook_ai_novel_promotion_redemptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  environment text NOT NULL,
  code text NOT NULL,
  recipient text REFERENCES zook_users(id) ON DELETE SET NULL,
  redeemed_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (environment, code, recipient),
  FOREIGN KEY (environment, code) REFERENCES zook_ai_novel_invite_codes(environment, code)
);
ALTER TABLE zook_ai_novel_invite_grants
  DROP CONSTRAINT zook_ai_novel_invite_grants_kind_check,
  ADD CHECK (kind IN ('starter','invite','chapter','milestone','promotion'));
CREATE INDEX zook_ai_novel_invite_redemptions_inviter
  ON zook_ai_novel_invite_redemptions(environment, inviter);
