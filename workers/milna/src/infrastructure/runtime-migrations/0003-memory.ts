import { learningRuntimeRulesVersion, memoryRuntimeRulesVersion, type RuntimeConfig } from "../../application/runtime-config.js";
import { json, text, type Row } from "../runtime-sqlite-rows.js";

export default function migrate(sql: SqlStorage) {
  sql.exec("ALTER TABLE runtime_state ADD COLUMN memory_highlights_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(memory_highlights_json))");
  sql.exec("ALTER TABLE runtime_state ADD COLUMN memory_trace_json TEXT NOT NULL DEFAULT 'null' CHECK(json_valid(memory_trace_json))");
  sql.exec(`CREATE TABLE memory_subjects (
    memory_id TEXT NOT NULL REFERENCES memories(id) ON DELETE CASCADE,
    subject_id TEXT NOT NULL,
    PRIMARY KEY(memory_id,subject_id)
  )`);
  sql.exec("CREATE INDEX idx_memory_subjects ON memory_subjects(subject_id,memory_id)");
  sql.exec(`CREATE TABLE memory_reinforcements (
    memory_id TEXT NOT NULL REFERENCES memories(id) ON DELETE CASCADE,
    turn_id TEXT NOT NULL,
    PRIMARY KEY(memory_id,turn_id)
  )`);
  for (const row of sql.exec<Row>("SELECT world_id,config_json FROM runtime_configuration").toArray()) {
    const config = json<RuntimeConfig>(row, "config_json");
    if (config.rulesVersion !== learningRuntimeRulesVersion) throw new Error("Unsupported legacy runtime configuration");
    sql.exec("UPDATE runtime_configuration SET config_json=? WHERE world_id=?",
      JSON.stringify({ ...config, rulesVersion: memoryRuntimeRulesVersion }), text(row, "world_id"));
  }
  // Earlier runtime schemas had no memories. Keep their activities intact and
  // start encoding new experiences from the existing simulation cursor.
}
