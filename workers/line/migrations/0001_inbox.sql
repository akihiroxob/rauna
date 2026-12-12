CREATE TABLE devices (
    id TEXT PRIMARY KEY NOT NULL,
    token_hash TEXT NOT NULL UNIQUE,
    enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1))
);

CREATE TABLE contacts (
    id TEXT PRIMARY KEY NOT NULL,
    device_id TEXT NOT NULL REFERENCES devices(id),
    line_user_id TEXT NOT NULL,
    display_name TEXT NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
    UNIQUE (device_id, line_user_id)
);

CREATE INDEX contacts_by_line_user ON contacts (line_user_id);

CREATE TABLE inbox_events (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    contact_id TEXT NOT NULL REFERENCES contacts(id),
    webhook_id TEXT NOT NULL,
    line_message_id TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('create', 'delete')),
    body TEXT,
    occurred_at_ms INTEGER NOT NULL,
    UNIQUE (contact_id, webhook_id),
    UNIQUE (contact_id, line_message_id, kind)
);
