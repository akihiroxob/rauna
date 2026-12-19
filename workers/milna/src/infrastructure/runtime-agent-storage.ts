import type { RuntimeState } from "../application/simulation-runtime.js";
import { validateObservation, type BeliefFact, type BeliefState, type FactValue, type PerceptionRecord } from "../domain/belief.js";
import type { Emotion, Satisfaction } from "../domain/cognition-state.js";
import type { SettledCommitment } from "../domain/commitments.js";
import { stepId, type Intention } from "../domain/intention.js";
import type { LearningState } from "../domain/experience-learning.js";
import type { RunningOperation } from "../domain/operation-execution.js";
import type { Operation } from "../domain/operations.js";
import type { ExpectedOutcome } from "../domain/planner.js";
import { worldTime } from "../domain/time.js";
import { bool, json, number, rows, syncRows, text, type Row } from "./runtime-sqlite-rows.js";

function encodeValue(value: FactValue): Row {
  return {
    value_type: value === null ? "null" : typeof value === "number" ? "real" : typeof value === "boolean" ? "bool" : "text",
    value_text: typeof value === "string" ? value : null,
    value_real: typeof value === "number" ? value : null,
    value_bool: typeof value === "boolean" ? Number(value) : null,
  };
}

function decodeValue(row: Row): FactValue {
  switch (text(row, "value_type")) {
    case "null": return null;
    case "text": return text(row, "value_text");
    case "real": return number(row, "value_real");
    case "bool": return bool(row, "value_bool");
    default: throw new Error("Invalid stored belief value type");
  }
}

// Validate the stored discriminated operation independently of the current
// physical world. An ongoing operation may have become impossible meanwhile.
function decodeOperation(row: Row): Operation {
  if (number(row, "schema_version") !== 1) throw new Error("Unknown operation schema");
  const kind = text(row, "operation_kind");
  const args = json<Record<string, unknown>>(row, "args_json");
  if (!args || typeof args !== "object" || Array.isArray(args)) throw new Error("Invalid operation arguments");
  const fields: Readonly<Record<string, readonly string[]>> = {
    move: ["destinationId"], grasp: ["targetId"], place: ["targetId", "destinationId", "relation"],
    consume: ["targetId", "amount"], observe: ["targetId"], read: ["targetId"], rest: ["durationSec"], wait: ["durationSec"],
    routine: ["place", "eventId", "label", "durationSec"],
  };
  if (!Object.hasOwn(fields, kind)) throw new Error("Unknown operation kind");
  const required = ["actorId", ...fields[kind]];
  if (Object.keys(args).length !== required.length || required.some(field => !Object.hasOwn(args, field))) {
    throw new Error("Invalid operation fields");
  }
  for (const field of required) {
    const value = args[field];
    if (field === "amount") {
      if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) throw new Error("Invalid amount");
    } else if (field === "durationSec") {
      if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1 || value > (kind === "rest" || kind === "routine" ? 1800 : 60)) {
        throw new Error("Invalid duration");
      }
    } else if (field === "relation") {
      if (value !== "on" && value !== "inside") throw new Error("Invalid placement relation");
    } else if (field === "label") {
      if (typeof value !== "string" || !value.trim() || [...value].length > 300) throw new Error("Invalid routine label");
    } else if (typeof value !== "string" || !value || value.includes(":")) throw new Error("Invalid operation entity ID");
  }
  return { kind, ...args } as Operation;
}

function saveIntention(sql: SqlStorage, agentId: string, intention: Intention | null) {
  const existing = rows(sql, "agent_intentions")[0];
  if (existing && existing.intention_id !== intention?.id) {
    sql.exec("DELETE FROM agent_intentions WHERE agent_id=?", agentId);
  }
  if (!intention) return;
  syncRows(sql, "agent_intentions", ["agent_id"], [{
    agent_id: agentId, intention_id: intention.id, goal_json: JSON.stringify(intention.goal),
    current_step: intention.currentStep, started_at: intention.startedAt, step_started_at: intention.stepStartedAt,
    step_ends_at: intention.stepEndsAt, status: intention.status, selection: intention.selection,
    expected_outcome_json: intention.expectedOutcome === null ? null : JSON.stringify(intention.expectedOutcome),
    step_expected_outcome_json: intention.stepExpectedOutcome == null ? null : JSON.stringify(intention.stepExpectedOutcome),
  }]);
  syncRows(sql, "agent_plan_operations", ["intention_id", "step"], intention.plan.map((operation, step) => {
    const { kind, ...args } = operation;
    return { intention_id: intention.id, step, operation_kind: kind, args_json: JSON.stringify(args), schema_version: 1 };
  }), true);
}

function loadIntention(sql: SqlStorage): { intention: Intention | null; running: RunningOperation | null } {
  const row = rows(sql, "agent_intentions")[0];
  if (!row) return { intention: null, running: null };
  const id = text(row, "intention_id");
  const ops = sql.exec<Row>("SELECT * FROM agent_plan_operations WHERE intention_id=? ORDER BY step", id).toArray();
  if (!ops.length || ops.some((op, index) => number(op, "step") !== index)) throw new Error("Invalid stored plan");
  const intention: Intention = {
    id, goal: json<Intention["goal"]>(row, "goal_json"),
    currentStep: number(row, "current_step"), startedAt: worldTime(number(row, "started_at")),
    stepStartedAt: row.step_started_at === null ? null : worldTime(number(row, "step_started_at")),
    stepEndsAt: row.step_ends_at === null ? null : worldTime(number(row, "step_ends_at")),
    plan: ops.map(decodeOperation),
    status: text(row, "status") as Intention["status"], selection: text(row, "selection") as Intention["selection"],
    expectedOutcome: row.expected_outcome_json === null ? null : json<ExpectedOutcome>(row, "expected_outcome_json"),
    stepExpectedOutcome: row.step_expected_outcome_json === null ? null : json<ExpectedOutcome>(row, "step_expected_outcome_json"),
  };
  if (intention.currentStep > intention.plan.length || intention.status === "running" && intention.currentStep >= intention.plan.length) {
    throw new Error("Stored intention cursor is outside its plan");
  }
  const running = intention.status === "running" && intention.stepStartedAt !== null && intention.stepEndsAt !== null ? {
    id: stepId(intention), operation: intention.plan[intention.currentStep], startedAt: intention.stepStartedAt, endsAt: intention.stepEndsAt,
  } : null;
  return { intention, running };
}

export function ensureAgent(sql: SqlStorage, worldId: string, state: RuntimeState) {
  const agentId = state.belief.agentId;
  syncRows(sql, "agents", ["agent_id"], [{
    agent_id: agentId, entity_id: agentId, personality_key: "milna-personality-v1", world_id: worldId,
  }]);
}

export function saveAgent(sql: SqlStorage, state: RuntimeState) {
  const agentId = state.belief.agentId;
  const at = state.execution.at;
  syncRows(sql, "agent_belief_states", ["agent_id", "subject_id", "predicate"], state.belief.facts.map(fact => {
    const { agentId: owner, ...observation } = fact;
    if (owner !== agentId) throw new Error("Belief agent mismatch");
    validateObservation(observation);
    return {
      agent_id: agentId, subject_id: fact.subjectId, predicate: fact.predicate, ...encodeValue(fact.value),
      confidence: fact.confidence, observed_at: fact.observedAt, source: fact.source,
      source_ref: fact.sourceRef ?? null, location_id: fact.locationId ?? null,
    };
  }), true);
  syncRows(sql, "agent_preference_states", ["agent_id", "feature_key"], Object.entries(state.preferences).map(([feature, value]) => ({
    agent_id: agentId, feature_key: feature, value, updated_at: at,
  })), true);
  syncRows(sql, "agent_emotion_states", ["agent_id"], [{ agent_id: agentId, ...state.emotions, updated_at: at }]);
  syncRows(sql, "agent_satisfaction_states", ["agent_id"], [{ agent_id: agentId, ...state.satisfaction, updated_at: at }]);
  syncRows(sql, "agent_commitments", ["id"], state.commitments.map(item => ({
    id: item.id, agent_id: agentId, starts_at: item.startsAt, ends_at: item.endsAt,
    location_id: item.locationId ?? null, purpose: item.purpose, importance: item.importance, status: item.status,
    missed_reason: item.missedReason ?? null,
  })));
  saveIntention(sql, agentId, state.intention);
}

export function saveLearning(sql: SqlStorage, state: RuntimeState, commitId: number) {
  const agentId = state.belief.agentId;
  syncRows(sql, "experience_stats", ["agent_id", "feature_key"], Object.entries(state.learning.stats).map(([key, stat]) => ({
    agent_id: agentId, feature_key: key, count: stat.count, mean: stat.mean, last_occurred_at: stat.lastOccurredAt,
  })));
  for (const [key, at] of Object.entries(state.learning.newSeen)) {
    sql.exec("INSERT INTO agent_seen_observations VALUES (?,?,?)", agentId, key, at);
  }
  for (const entry of state.learning.history) {
    sql.exec("INSERT INTO agent_state_history VALUES (?,?,?,?,?,?,?,?,?)", entry.id, agentId, entry.occurredAt,
      entry.stateType, entry.stateKey, entry.before, entry.after, entry.activityId, commitId);
  }
}

function loadLearning(sql: SqlStorage, agentId: string): LearningState {
  return {
    stats: Object.fromEntries(sql.exec<Row>("SELECT * FROM experience_stats WHERE agent_id=?", agentId).toArray().map(row => [
      text(row, "feature_key"), { count: number(row, "count"), mean: number(row, "mean"), lastOccurredAt: worldTime(number(row, "last_occurred_at")) },
    ])),
    receipts: Object.fromEntries(sql.exec<Row>("SELECT id,experience_fingerprint FROM agent_activities WHERE agent_id=? AND type='experience'", agentId)
      .toArray().map(row => [text(row, "id"), text(row, "experience_fingerprint")])),
    seen: new Set(sql.exec<Row>("SELECT fact_key FROM agent_seen_observations WHERE agent_id=?", agentId).toArray().map(row => text(row, "fact_key"))),
    history: [], newReceipts: {}, newSeen: {},
  };
}

export function loadAgent(sql: SqlStorage, worldId: string, latestSamples = true) {
  const agent = sql.exec<Row>("SELECT * FROM agents WHERE world_id=?", worldId).one();
  const agentId = text(agent, "agent_id");
  const facts: BeliefFact[] = sql.exec<Row>("SELECT * FROM agent_belief_states WHERE agent_id=? ORDER BY subject_id,predicate", agentId).toArray().map(row => {
    const observation = {
      subjectId: text(row, "subject_id"), predicate: text(row, "predicate"), value: decodeValue(row),
      observedAt: worldTime(number(row, "observed_at")), confidence: number(row, "confidence"),
      source: text(row, "source") as BeliefFact["source"],
      ...(row.source_ref !== null ? { sourceRef: text(row, "source_ref") } : {}),
      ...(row.location_id !== null ? { locationId: text(row, "location_id") } : {}),
    };
    validateObservation(observation);
    return { agentId, ...observation };
  });
  // Only the most recently recorded sample of each fact is needed for the next
  // sampling threshold. Full activities remain append-only in SQLite.
  const activities = sql.exec<Row>(latestSamples
    ? "SELECT details_json FROM agent_latest_perceptions WHERE agent_id=? ORDER BY occurred_at,sequence"
    : `WITH latest AS (
    SELECT details_json, occurred_at, sequence, ROW_NUMBER() OVER (
      PARTITION BY json_extract(payload_json,'$.fact.subjectId'), json_extract(payload_json,'$.fact.predicate'),
        json_extract(details_json,'$.accepted')
      ORDER BY occurred_at DESC, sequence DESC) AS rank
    FROM agent_activities WHERE agent_id=? AND type='perception'
  ) SELECT details_json FROM latest WHERE rank=1 ORDER BY occurred_at, sequence`, agentId).toArray()
    .map(row => {
      const record = json<PerceptionRecord>(row, "details_json");
      validateObservation(record.fact);
      if (record.agentId !== agentId) throw new Error("Recorded perception agent mismatch");
      return record;
    });
  const belief: BeliefState = { agentId, facts, activities };
  const preferences = Object.fromEntries(sql.exec<Row>("SELECT * FROM agent_preference_states WHERE agent_id=?", agentId).toArray()
    .map(row => [text(row, "feature_key"), number(row, "value")]));
  const emotionRow = sql.exec<Row>("SELECT * FROM agent_emotion_states WHERE agent_id=?", agentId).one();
  const emotions: Emotion = {
    joy: number(emotionRow, "joy"), sadness: number(emotionRow, "sadness"), fear: number(emotionRow, "fear"),
    anger: number(emotionRow, "anger"), surprise: number(emotionRow, "surprise"),
  };
  const satisfied = sql.exec<Row>("SELECT * FROM agent_satisfaction_states WHERE agent_id=?", agentId).one();
  const satisfaction: Satisfaction = { exploration: number(satisfied, "exploration"), social: number(satisfied, "social") };
  const commitments: SettledCommitment[] = sql.exec<Row>("SELECT * FROM agent_commitments WHERE agent_id=? ORDER BY starts_at,id", agentId).toArray()
    .map(row => ({
      id: text(row, "id"), startsAt: worldTime(number(row, "starts_at")), endsAt: worldTime(number(row, "ends_at")),
      ...(row.location_id !== null ? { locationId: text(row, "location_id") } : {}),
      purpose: text(row, "purpose"), importance: number(row, "importance"), status: text(row, "status") as SettledCommitment["status"],
      ...(row.missed_reason !== null ? { missedReason: text(row, "missed_reason") as SettledCommitment["missedReason"] } : {}),
    }));
  return { belief, preferences, emotions, satisfaction, commitments, learning: loadLearning(sql, agentId), ...loadIntention(sql) };
}
