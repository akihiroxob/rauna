import { previousRuntimeRulesVersion, learningRuntimeRulesVersion, type RuntimeConfig } from "../../application/runtime-config.js";
import { sensoryRewards } from "../../config/sensory-rewards.js";
import { validateObservation, type Observation, type PerceptionRecord } from "../../domain/belief.js";
import { noveltyKey } from "../../domain/experience-learning.js";
import { loadAgent } from "../runtime-agent-storage.js";
import { json, text, type Row } from "../runtime-sqlite-rows.js";

export default function migrate(sql: SqlStorage) {
  sql.exec("ALTER TABLE agent_intentions ADD COLUMN step_expected_outcome_json TEXT CHECK(step_expected_outcome_json IS NULL OR json_valid(step_expected_outcome_json))");
  sql.exec("ALTER TABLE agent_activities ADD COLUMN experience_fingerprint TEXT CHECK(experience_fingerprint IS NULL OR length(experience_fingerprint)=64)");
  sql.exec("CREATE INDEX idx_experience_receipts ON agent_activities(agent_id,id) WHERE type='experience'");
  sql.exec(`CREATE TABLE agent_seen_observations (
    agent_id TEXT NOT NULL REFERENCES agents(agent_id),
    fact_key TEXT NOT NULL,
    first_observed_at INTEGER NOT NULL,
    PRIMARY KEY(agent_id,fact_key)
  )`);
  for (const row of sql.exec<Row>("SELECT * FROM runtime_configuration").toArray()) {
    const config = json<Omit<RuntimeConfig, "sensoryRewards">>(row, "config_json");
    if (config.rulesVersion !== previousRuntimeRulesVersion) throw new Error("Unsupported legacy runtime configuration");
    const worldId = text(row, "world_id");
    sql.exec("UPDATE runtime_configuration SET config_json=? WHERE world_id=?",
      JSON.stringify({ ...config, rulesVersion: learningRuntimeRulesVersion, sensoryRewards }), worldId);
  }
  // Existing perceptions establish familiarity; there is no retroactive reward
  // or fabricated prediction for an operation started by the previous runtime.
  function remember(agentId: string, fact: Observation) {
    validateObservation(fact);
    const key = noveltyKey(fact);
    if (key) sql.exec(`INSERT INTO agent_seen_observations VALUES (?,?,?)
      ON CONFLICT(agent_id,fact_key) DO UPDATE SET first_observed_at=min(first_observed_at,excluded.first_observed_at)`,
      agentId, key, fact.observedAt);
  }
  for (const row of sql.exec<Row>("SELECT agent_id,details_json FROM agent_activities WHERE type='perception'").toArray()) {
    const record = json<PerceptionRecord>(row, "details_json");
    if (record.accepted) remember(text(row, "agent_id"), record.fact);
  }
  for (const row of sql.exec<Row>("SELECT world_id FROM agents").toArray()) {
    const { belief } = loadAgent(sql, text(row, "world_id"), false);
    for (const { agentId, ...fact } of belief.facts) remember(agentId, fact);
  }
}
