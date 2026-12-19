export default function migrate(sql: SqlStorage) {
  sql.exec(`CREATE TABLE routine_state (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    occupied TEXT NOT NULL CHECK (occupied IN ('home', 'school', 'rest', 'sleep')),
    until_time INTEGER,
    wetness INTEGER NOT NULL CHECK (wetness BETWEEN 0 AND 3600),
    fatigue INTEGER NOT NULL CHECK (fatigue BETWEEN 0 AND 43200),
    CHECK ((occupied = 'home') = (until_time IS NULL))
  )`);
  sql.exec("INSERT INTO routine_state VALUES (1, 'home', NULL, 0, 0)");
  sql.exec("ALTER TABLE agent_activities RENAME TO breakfast_activities_v2");
  sql.exec(`CREATE TABLE agent_activities (
    id INTEGER PRIMARY KEY,
    occurred_at INTEGER NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('move', 'observe', 'grasp', 'consume', 'school', 'rest', 'sleep')),
    commit_id INTEGER NOT NULL REFERENCES simulation_commits(id),
    UNIQUE (occurred_at, kind)
  )`);
  sql.exec("INSERT INTO agent_activities SELECT id, occurred_at, kind, commit_id FROM breakfast_activities_v2");
  sql.exec("DROP TABLE breakfast_activities_v2");
}
