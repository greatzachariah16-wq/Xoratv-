-- Phase 1: review state and privacy-preserving visitor recovery capture.
-- All fields are nullable/additive so historical click rows remain unchanged.
ALTER TABLE gg_clicks ADD COLUMN review_flag TEXT;
ALTER TABLE gg_clicks ADD COLUMN ip_hash TEXT;
ALTER TABLE gg_clicks ADD COLUMN ip_prefix_hash TEXT;
ALTER TABLE gg_clicks ADD COLUMN ua_hash TEXT;
ALTER TABLE gg_clicks ADD COLUMN asn INTEGER;
ALTER TABLE gg_clicks ADD COLUMN city TEXT;
ALTER TABLE gg_clicks ADD COLUMN region TEXT;
ALTER TABLE gg_clicks ADD COLUMN accept_language TEXT;
ALTER TABLE gg_clicks ADD COLUMN visitor_user_id TEXT;
ALTER TABLE gg_clicks ADD COLUMN recovery_code TEXT;

CREATE INDEX IF NOT EXISTS idx_gg_clicks_visitor_user_created
  ON gg_clicks(visitor_user_id, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_gg_clicks_recovery_code
  ON gg_clicks(recovery_code)
  WHERE recovery_code IS NOT NULL;
