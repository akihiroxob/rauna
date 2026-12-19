export default function migrate(sql: SqlStorage) {
  // Earlier checkpoints have no recorded rules version.
  sql.exec("ALTER TABLE simulation_commits ADD COLUMN rules_version TEXT");
}
