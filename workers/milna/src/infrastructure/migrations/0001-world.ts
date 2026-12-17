export default function migrate(sql: SqlStorage) {
  sql.exec(`CREATE TABLE simulation_commits (
    id INTEGER PRIMARY KEY,
    world_id TEXT NOT NULL,
    simulated_from INTEGER NOT NULL CHECK (simulated_from >= 0),
    simulated_to INTEGER NOT NULL CHECK (simulated_to >= simulated_from),
    committed_at INTEGER NOT NULL,
    rng_state INTEGER NOT NULL CHECK (rng_state BETWEEN 1 AND 4294967295)
  )`);
  sql.exec(`CREATE TABLE world_region_states (
    occurred_at INTEGER PRIMARY KEY,
    weather TEXT NOT NULL CHECK (weather IN ('clear', 'rain'))
  )`);
}
