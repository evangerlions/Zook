CREATE INDEX zook_ai_novel_promotion_history
  ON zook_ai_novel_promotion_redemptions (environment, recipient, redeemed_at DESC);
