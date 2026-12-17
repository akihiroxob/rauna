export default function migrate(sql: SqlStorage) {
  sql.exec(`CREATE TABLE learned_experiences (
    activity_id INTEGER PRIMARY KEY REFERENCES agent_activities(id),
    feature TEXT NOT NULL CHECK (feature = 'taste:sweet'),
    reward REAL NOT NULL CHECK (reward BETWEEN -1 AND 1)
  )`);
  sql.exec(`CREATE TABLE agent_preferences (
    feature TEXT PRIMARY KEY,
    score REAL NOT NULL CHECK (score BETWEEN -1 AND 1),
    count INTEGER NOT NULL CHECK (count >= 0),
    mean REAL NOT NULL CHECK (mean BETWEEN -1 AND 1)
  )`);
  sql.exec("INSERT INTO agent_preferences VALUES ('taste:sweet', 0.6, 0, 0)");
  sql.exec(`CREATE TABLE memories (
    id INTEGER PRIMARY KEY,
    kind TEXT NOT NULL CHECK (kind = 'sweet-apple'),
    occurred_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL CHECK (expires_at > occurred_at)
  )`);
}
