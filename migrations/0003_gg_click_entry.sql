-- Golden Goose visitor-entry diagnostics. Existing click rows remain valid.
ALTER TABLE gg_clicks ADD COLUMN entry_type TEXT CHECK (entry_type IS NULL OR entry_type IN ('direct', 'share_page'));
ALTER TABLE gg_clicks ADD COLUMN user_agent TEXT;
ALTER TABLE gg_clicks ADD COLUMN referrer TEXT;
ALTER TABLE gg_clicks ADD COLUMN country TEXT;
