export default function migrate(sql: SqlStorage) {
  sql.exec(`CREATE TABLE simulation_fixtures (
    initial_commit_id INTEGER PRIMARY KEY REFERENCES simulation_commits(id),
    fixture_id TEXT NOT NULL,
    seed_json TEXT NOT NULL CHECK (json_valid(seed_json))
  )`);
}
