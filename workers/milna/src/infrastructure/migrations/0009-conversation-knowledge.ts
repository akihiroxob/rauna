export default function migrate(sql: SqlStorage, fromVersion: number) {
  sql.exec(`ALTER TABLE demo_chat_turns ADD COLUMN memory_exchange INTEGER NOT NULL DEFAULT 0
    CHECK (memory_exchange IN (0, 1))`);
  sql.exec(`CREATE TABLE conversation_knowledge (
    memory_id TEXT NOT NULL UNIQUE REFERENCES memories(id) ON DELETE CASCADE,
    conversation_id TEXT NOT NULL,
    subject TEXT NOT NULL,
    predicate TEXT NOT NULL,
    source_request_id TEXT,
    PRIMARY KEY (conversation_id, subject, predicate)
  )`);
  if (fromVersion !== 8) return;
  // Version 8 saved the value without its original time or source request ID.
  sql.exec(`INSERT INTO memories (id, summary)
    SELECT 'testimony:' || conversation_id, favorite_flower FROM demo_chat_testimony`);
  sql.exec(`INSERT INTO conversation_knowledge (memory_id, conversation_id, subject, predicate)
    SELECT 'testimony:' || conversation_id, conversation_id, '相手', '好きな花' FROM demo_chat_testimony`);
  sql.exec(`UPDATE demo_chat_turns SET memory_exchange = 1
    WHERE json_extract(reply_json, '$.source') = 'record'
      AND (json_extract(reply_json, '$.usedFactIds[0]') = 'testimony:favorite-flower'
        OR json_extract(reply_json, '$.text') LIKE '%」が好きなんだね。覚えておくね！'
        OR json_extract(reply_json, '$.text') IN (
          '好きな花の記憶を消したよ。', 'うーん、好きな花は思い出せないな。',
          '会話画面で「今日」を選ぶと、好きな花を覚えたり思い出したりできるよ。'
        ))`);
  sql.exec("DROP TABLE demo_chat_testimony");
}
