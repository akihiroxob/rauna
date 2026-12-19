export default function migrate(sql: SqlStorage) {
  // Only usage and timing are recorded. Prompts and candidate replies are not
  // copied into diagnostic storage.
  sql.exec("ALTER TABLE pending_events ADD COLUMN model_calls_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(model_calls_json))");
}
