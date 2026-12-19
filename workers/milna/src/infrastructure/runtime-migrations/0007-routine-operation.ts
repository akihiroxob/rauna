// SQLite cannot extend a CHECK constraint in place. Preserve all existing
// intention steps in the same migration transaction.
export default function migrate(sql: SqlStorage) {
  sql.exec(`CREATE TABLE agent_plan_operations_v7 (
    intention_id TEXT NOT NULL REFERENCES agent_intentions(intention_id) ON DELETE CASCADE,
    step INTEGER NOT NULL CHECK(step >= 0),
    operation_kind TEXT NOT NULL CHECK(operation_kind IN ('move','grasp','place','consume','observe','read','rest','wait','routine')),
    args_json TEXT NOT NULL CHECK(args_json IS NULL OR json_valid(args_json)),
    schema_version INTEGER NOT NULL,
    PRIMARY KEY(intention_id,step),
    CHECK(schema_version=1)
  )`);
  sql.exec("INSERT INTO agent_plan_operations_v7 SELECT * FROM agent_plan_operations");
  sql.exec("DROP TABLE agent_plan_operations");
  sql.exec("ALTER TABLE agent_plan_operations_v7 RENAME TO agent_plan_operations");
  sql.exec("ALTER TABLE runtime_state ADD COLUMN scheduled_wear TEXT CHECK(scheduled_wear IN ('pajamas','home','uniform','casual'))");
}
