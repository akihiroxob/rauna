export default function migrate(sql: SqlStorage) {
  sql.exec(`CREATE TABLE demo_chat_turns (
    sequence INTEGER PRIMARY KEY,
    conversation_id TEXT NOT NULL,
    request_id TEXT NOT NULL,
    days_later INTEGER NOT NULL CHECK (days_later IN (0, 1, 2, 8)),
    question TEXT NOT NULL,
    reply_json TEXT,
    claim_token TEXT,
    lease_until INTEGER,
    UNIQUE (conversation_id, request_id),
    CHECK ((reply_json IS NULL AND claim_token IS NOT NULL AND lease_until IS NOT NULL)
        OR (reply_json IS NOT NULL AND claim_token IS NULL AND lease_until IS NULL))
  )`);
  sql.exec(`CREATE INDEX demo_chat_recent
    ON demo_chat_turns(conversation_id, days_later, sequence DESC)
    WHERE reply_json IS NOT NULL`);
}
