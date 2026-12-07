-- Golden Goose v3 Phase 3: D1 earnings ledger and append-only admin audit.
-- Additive only: existing click, callback, and non-GG earnings records are untouched.
ALTER TABLE gg_clicks ADD COLUMN released_minor INTEGER NOT NULL DEFAULT 0;
ALTER TABLE gg_clicks ADD COLUMN hold_flag INTEGER NOT NULL DEFAULT 0;
ALTER TABLE gg_clicks ADD COLUMN hold_reason TEXT;
ALTER TABLE gg_clicks ADD COLUMN forfeited_at TEXT;
ALTER TABLE gg_clicks ADD COLUMN forfeit_reason TEXT;
ALTER TABLE gg_clicks ADD COLUMN source TEXT NOT NULL DEFAULT 'callback';

CREATE INDEX IF NOT EXISTS idx_gg_clicks_earnings_creator
  ON gg_clicks(creator_id, status, converted_at);

CREATE TABLE IF NOT EXISTS gg_admin_actions (
  action_id TEXT PRIMARY KEY,
  click_id TEXT NOT NULL,
  creator_id TEXT,
  action TEXT NOT NULL,
  amount_minor INTEGER,
  reason TEXT,
  note TEXT,
  admin_id TEXT,
  report_id TEXT,
  batch_id TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_gg_admin_actions_click_created
  ON gg_admin_actions(click_id, created_at);
CREATE INDEX IF NOT EXISTS idx_gg_admin_actions_batch
  ON gg_admin_actions(batch_id) WHERE batch_id IS NOT NULL;
