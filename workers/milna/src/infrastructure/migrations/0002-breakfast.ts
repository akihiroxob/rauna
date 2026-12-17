export default function migrate(sql: SqlStorage) {
  sql.exec(`CREATE TABLE breakfast_state (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    location TEXT NOT NULL CHECK (location IN ('bedroom', 'kitchen')),
    apple_position TEXT NOT NULL CHECK (apple_position IN ('table', 'held', 'consumed')),
    noticed_apple INTEGER NOT NULL CHECK (noticed_apple IN (0, 1)),
    energy REAL NOT NULL CHECK (energy BETWEEN 0 AND 1)
  )`);
  sql.exec(`CREATE TABLE agent_activities (
    id INTEGER PRIMARY KEY,
    occurred_at INTEGER NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('move', 'observe', 'grasp', 'consume')),
    commit_id INTEGER NOT NULL REFERENCES simulation_commits(id),
    UNIQUE (occurred_at, kind)
  )`);
  // A world created before the breakfast simulation starts from the same fixture.
  sql.exec("INSERT INTO breakfast_state VALUES (1, 'bedroom', 'table', 0, 0.3)");
}
