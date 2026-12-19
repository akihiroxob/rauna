import { rebuildLatestPerceptions } from "../runtime-perception-storage.js";

export default function migrate(sql: SqlStorage) {
  sql.exec(`CREATE TABLE agent_latest_perceptions (
    agent_id TEXT NOT NULL REFERENCES agents(agent_id),
    subject_id TEXT NOT NULL,
    predicate TEXT NOT NULL,
    accepted INTEGER NOT NULL CHECK(accepted IN (0,1)),
    occurred_at INTEGER NOT NULL,
    sequence INTEGER NOT NULL,
    details_json TEXT NOT NULL CHECK(json_valid(details_json)),
    PRIMARY KEY(agent_id,subject_id,predicate,accepted)
  )`);
  rebuildLatestPerceptions(sql);
}
