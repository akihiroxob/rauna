export default function migrate(sql: SqlStorage) {
  sql.exec("ALTER TABLE memories RENAME TO meal_memories_v5");
  sql.exec(`CREATE TABLE memories (
    id TEXT NOT NULL PRIMARY KEY,
    activity_id INTEGER UNIQUE,
    occurred_at INTEGER CHECK (occurred_at >= 0),
    expires_at INTEGER CHECK (expires_at > occurred_at),
    summary TEXT NOT NULL CHECK (length(summary) > 0),
    CHECK (expires_at IS NULL OR occurred_at IS NOT NULL)
  )`);
  sql.exec(`CREATE TABLE memory_tags (
    memory_id TEXT NOT NULL REFERENCES memories(id) ON DELETE CASCADE,
    tag TEXT NOT NULL,
    PRIMARY KEY (memory_id, tag)
  )`);
  sql.exec("CREATE INDEX memory_tags_by_tag ON memory_tags (tag, memory_id)");
  sql.exec(`INSERT INTO memories
    SELECT 'activity:' || id, id, occurred_at, expires_at, '甘いリンゴを朝ごはんに食べたことを覚えている'
    FROM meal_memories_v5`);
  sql.exec("INSERT INTO memory_tags SELECT id, 'meal' FROM memories");
  sql.exec("DROP TABLE meal_memories_v5");
  // This preset has no established date or expiry.
  sql.exec("INSERT INTO memories (id, summary) VALUES ('preset:fia-first-meeting', ?)",
    "フィアと初めて話したのは、街の図書館。フィアが地図でノラセラの川を上流へたどっていて、ミルナは上流の澄んだ沢の話をした。その後も図書館で会い、海や森の話をして仲良くなった。");
  sql.exec(`INSERT INTO memory_tags VALUES ('preset:fia-first-meeting', 'friendship'),
    ('preset:fia-first-meeting', 'fia'), ('preset:fia-first-meeting', 'library')`);
}
