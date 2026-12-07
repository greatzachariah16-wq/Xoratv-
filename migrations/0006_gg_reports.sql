-- Golden Goose v3 Phase 4: report linkage, candidate matching and D1 support store.
-- Additive only. Existing RTDB tickets and historical click rows are not imported or deleted.
CREATE TABLE IF NOT EXISTS gg_reports (
  report_id TEXT PRIMARY KEY,
  rtdb_key TEXT,
  click_id TEXT,
  reporter TEXT,
  creator_id TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_gg_reports_click ON gg_reports(click_id);
CREATE INDEX IF NOT EXISTS idx_gg_reports_created ON gg_reports(created_at);
CREATE TABLE IF NOT EXISTS gg_report_candidates (
  candidate_id TEXT PRIMARY KEY,
  report_id TEXT NOT NULL,
  click_id TEXT NOT NULL,
  score INTEGER NOT NULL DEFAULT 0,
  reasons_json TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  linked_at TEXT,
  UNIQUE(report_id, click_id)
);
CREATE INDEX IF NOT EXISTS idx_gg_report_candidates_report_score
  ON gg_report_candidates(report_id, score DESC);
CREATE TABLE IF NOT EXISTS support_tickets (
  ticket_id TEXT PRIMARY KEY,
  rtdb_key TEXT,
  user_id TEXT,
  email TEXT,
  display_name TEXT,
  username TEXT,
  category TEXT NOT NULL,
  subject TEXT NOT NULL,
  message TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open',
  priority TEXT NOT NULL DEFAULT 'normal',
  context_json TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_support_tickets_user_created
  ON support_tickets(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_support_tickets_status_created
  ON support_tickets(status, created_at DESC);
CREATE TABLE IF NOT EXISTS support_replies (
  reply_id TEXT PRIMARY KEY,
  ticket_id TEXT NOT NULL,
  sender TEXT NOT NULL,
  sender_name TEXT NOT NULL,
  message TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_support_replies_ticket_created
  ON support_replies(ticket_id, created_at);
CREATE TABLE IF NOT EXISTS support_events (
  event_id TEXT PRIMARY KEY,
  ticket_id TEXT NOT NULL,
  event_type TEXT NOT NULL,
  actor_id TEXT,
  payload_json TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_support_events_ticket_created
  ON support_events(ticket_id, created_at);
CREATE TABLE IF NOT EXISTS store_cutovers (
  domain TEXT PRIMARY KEY,
  cutover_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- Per-sale event ledger allows every rebill to observe its own release window.
CREATE TABLE IF NOT EXISTS gg_earning_events (
  event_key TEXT PRIMARY KEY,
  click_id TEXT NOT NULL,
  creator_id TEXT NOT NULL,
  payout_minor INTEGER NOT NULL,
  commission_minor INTEGER NOT NULL,
  released_minor INTEGER NOT NULL DEFAULT 0,
  source TEXT NOT NULL DEFAULT 'callback',
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  released_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_gg_earning_events_release
  ON gg_earning_events(released_at, created_at, click_id);
CREATE INDEX IF NOT EXISTS idx_gg_earning_events_click
  ON gg_earning_events(click_id, created_at);
