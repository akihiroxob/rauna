import type { PerceptionRecord } from "../domain/belief.js";

// Sampling compares each observation with its latest recorded predecessor.
// The complete Activity log is retained independently for conversation/history.
export function rebuildLatestPerceptions(sql: SqlStorage, agentId?: string) {
  sql.exec("DELETE FROM agent_latest_perceptions" + (agentId ? " WHERE agent_id=?" : ""), ...(agentId ? [agentId] : []));
  sql.exec(`INSERT INTO agent_latest_perceptions
    (agent_id,subject_id,predicate,accepted,occurred_at,sequence,details_json)
    SELECT agent_id,subject_id,predicate,accepted,occurred_at,sequence,details_json FROM (
      SELECT agent_id,json_extract(payload_json,'$.fact.subjectId') AS subject_id,
        json_extract(payload_json,'$.fact.predicate') AS predicate,
        json_extract(details_json,'$.accepted') AS accepted,occurred_at,sequence,details_json,
        ROW_NUMBER() OVER (PARTITION BY agent_id,json_extract(payload_json,'$.fact.subjectId'),
          json_extract(payload_json,'$.fact.predicate'),json_extract(details_json,'$.accepted')
          ORDER BY occurred_at DESC,sequence DESC) AS rank
      FROM agent_activities WHERE type='perception' ${agentId ? "AND agent_id=?" : ""}
    ) WHERE rank=1`, ...(agentId ? [agentId] : []));
}

export function saveLatestPerception(sql: SqlStorage, agentId: string, sequence: number, record: PerceptionRecord) {
  sql.exec(`INSERT INTO agent_latest_perceptions VALUES (?,?,?,?,?,?,?)
    ON CONFLICT(agent_id,subject_id,predicate,accepted) DO UPDATE SET
      occurred_at=excluded.occurred_at,sequence=excluded.sequence,details_json=excluded.details_json
    WHERE excluded.occurred_at>agent_latest_perceptions.occurred_at OR
      (excluded.occurred_at=agent_latest_perceptions.occurred_at AND excluded.sequence>agent_latest_perceptions.sequence)`,
  agentId, record.fact.subjectId, record.fact.predicate, Number(record.accepted), record.fact.observedAt, sequence, JSON.stringify(record));
}
