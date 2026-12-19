import { memoryRuntimeRulesVersion, runtimeRulesVersion, type RuntimeConfig } from "../../application/runtime-config.js";
import { json, text, type Row } from "../runtime-sqlite-rows.js";

export default function migrate(sql: SqlStorage) {
  sql.exec("ALTER TABLE runtime_state ADD COLUMN conversation_boundary_json TEXT CHECK(conversation_boundary_json IS NULL OR json_valid(conversation_boundary_json))");
  sql.exec("ALTER TABLE runtime_state ADD COLUMN next_ingress_order INTEGER NOT NULL DEFAULT 1 CHECK(next_ingress_order>0)");
  sql.exec("ALTER TABLE messages ADD COLUMN ingress_order INTEGER");
  sql.exec("ALTER TABLE pending_events ADD COLUMN request_fingerprint TEXT");
  sql.exec("ALTER TABLE pending_events ADD COLUMN result_json TEXT CHECK(result_json IS NULL OR json_valid(result_json))");
  sql.exec("CREATE INDEX idx_messages_ingress ON messages(agent_id,conversation_id,ingress_order,direction)");
  for (const row of sql.exec<Row>("SELECT world_id,config_json FROM runtime_configuration").toArray()) {
    const config = json<RuntimeConfig>(row, "config_json");
    if (config.rulesVersion !== memoryRuntimeRulesVersion) throw new Error("Unsupported legacy runtime configuration");
    sql.exec("UPDATE runtime_configuration SET config_json=? WHERE world_id=?",
      JSON.stringify({ ...config, rulesVersion: runtimeRulesVersion }), text(row, "world_id"));
  }
}
