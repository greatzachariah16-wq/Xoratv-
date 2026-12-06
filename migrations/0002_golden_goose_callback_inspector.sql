-- Additive callback inspector fields. Existing receipts and legacy event tables are retained.
ALTER TABLE gg_postback_inbox ADD COLUMN dedupe_key TEXT;
ALTER TABLE gg_postback_inbox ADD COLUMN raw_headers_json TEXT;
ALTER TABLE gg_postback_inbox ADD COLUMN response_status INTEGER;
ALTER TABLE gg_postback_inbox ADD COLUMN response_text TEXT;
UPDATE gg_postback_inbox SET dedupe_key = 'legacy:' || request_id WHERE dedupe_key IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_gg_postback_inbox_dedupe ON gg_postback_inbox(dedupe_key);
CREATE INDEX IF NOT EXISTS idx_gg_postback_inbox_creator_received ON gg_postback_inbox(creator_id, received_at);
