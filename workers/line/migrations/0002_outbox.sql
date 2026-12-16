ALTER TABLE inbox_events ADD COLUMN direction TEXT NOT NULL DEFAULT 'incoming'
    CHECK (direction IN ('incoming', 'outgoing'));

CREATE TABLE outgoing_requests (
    retry_key TEXT PRIMARY KEY NOT NULL,
    contact_id TEXT NOT NULL REFERENCES contacts(id),
    device_id TEXT NOT NULL REFERENCES devices(id),
    line_user_id TEXT NOT NULL,
    text_hash TEXT NOT NULL,
    first_attempt_ms INTEGER NOT NULL,
    sent_at_ms INTEGER
);
