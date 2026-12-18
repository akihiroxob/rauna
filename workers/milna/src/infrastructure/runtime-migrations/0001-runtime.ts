// rev.3 section 11.1, with the additional fields used by the implemented runtime.
export default function migrate(sql: SqlStorage) {
  sql.exec(`
CREATE TABLE simulation_commits (
  id INTEGER PRIMARY KEY,
  world_id TEXT NOT NULL,
  simulated_from INTEGER NOT NULL,
  simulated_to INTEGER NOT NULL,
  committed_at INTEGER NOT NULL,
  trigger TEXT NOT NULL CHECK(trigger IN ('seed','batch','device_open','conversation','recovery')),
  rng_state INTEGER NOT NULL CHECK(rng_state > 0),
  rules_version TEXT NOT NULL,
  phase TEXT NOT NULL CHECK(phase IN ('settled','conversation_barrier')),
  event_count INTEGER NOT NULL CHECK(event_count >= 0),
  duration_ms INTEGER NOT NULL CHECK(duration_ms >= 0),
  CHECK(simulated_to >= simulated_from),
  CHECK(rng_state <= 4294967295)
);

CREATE TABLE world_regions (
  region_id TEXT PRIMARY KEY NOT NULL,
  world_id TEXT NOT NULL,
  name TEXT NOT NULL,
  climate_key TEXT NOT NULL
);

CREATE TABLE world_region_states (
  region_id TEXT NOT NULL REFERENCES world_regions(region_id),
  occurred_at INTEGER NOT NULL,
  commit_id INTEGER NOT NULL REFERENCES simulation_commits(id),
  weather TEXT NOT NULL CHECK(weather IN ('clear','cloudy','rain','snow','fog')),
  temperature_c REAL NOT NULL,
  magic_density REAL NOT NULL CHECK(magic_density >= 0),
  next_weather_at INTEGER NOT NULL,
  PRIMARY KEY(region_id,occurred_at,commit_id),
  CHECK(next_weather_at > occurred_at)
);

CREATE TABLE spaces (
  space_id TEXT PRIMARY KEY NOT NULL,
  region_id TEXT NOT NULL REFERENCES world_regions(region_id),
  name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('room','outdoor','school','road','other')),
  is_active INTEGER NOT NULL CHECK(is_active IN (0,1)),
  has_window INTEGER NOT NULL CHECK(has_window IN (0,1)),
  safe_to_rest INTEGER CHECK(safe_to_rest IN (0,1))
);

CREATE TABLE space_connections (
  from_space_id TEXT NOT NULL REFERENCES spaces(space_id),
  to_space_id TEXT NOT NULL REFERENCES spaces(space_id),
  distance_m REAL NOT NULL CHECK(distance_m > 0),
  traversable INTEGER NOT NULL CHECK(traversable IN (0,1)),
  PRIMARY KEY(from_space_id,to_space_id),
  CHECK(from_space_id <> to_space_id)
);

CREATE TABLE entities (
  entity_id TEXT PRIMARY KEY NOT NULL,
  world_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  name TEXT NOT NULL
);

CREATE TABLE entity_states (
  entity_id TEXT PRIMARY KEY NOT NULL REFERENCES entities(entity_id),
  exists_flag INTEGER NOT NULL CHECK(exists_flag IN (0,1)),
  updated_at INTEGER NOT NULL
);

CREATE TABLE entity_relations (
  subject_id TEXT NOT NULL REFERENCES entities(entity_id),
  relation_group TEXT NOT NULL CHECK(relation_group IN ('spatial','structural','social')),
  relation_key TEXT NOT NULL,
  predicate TEXT NOT NULL CHECK(predicate IN ('locatedIn','inside','on','heldBy','attachedTo','partOf','ownedBy')),
  object_id TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY(subject_id,relation_group,relation_key),
  CHECK((relation_group='spatial' AND relation_key='parent' AND predicate IN ('locatedIn','inside','on','heldBy')) OR (relation_group='structural' AND predicate IN ('attachedTo','partOf')) OR (relation_group='social' AND predicate='ownedBy')),
  CHECK(subject_id <> object_id)
);

CREATE TABLE space_environment_states (
  space_id TEXT PRIMARY KEY NOT NULL REFERENCES spaces(space_id),
  temperature_c REAL NOT NULL,
  wetness REAL NOT NULL CHECK(wetness BETWEEN 0 AND 1),
  updated_at INTEGER NOT NULL
);

CREATE TABLE component_physical_states (
  entity_id TEXT PRIMARY KEY NOT NULL REFERENCES entities(entity_id),
  mass_g REAL NOT NULL CHECK(mass_g >= 0),
  movable INTEGER NOT NULL CHECK(movable IN (0,1)),
  size_cm3 REAL NOT NULL CHECK(size_cm3 >= 0),
  updated_at INTEGER NOT NULL
);

CREATE TABLE component_appearance_states (
  entity_id TEXT PRIMARY KEY NOT NULL REFERENCES entities(entity_id),
  color TEXT NOT NULL,
  shape TEXT NOT NULL,
  pattern TEXT,
  updated_at INTEGER NOT NULL
);

CREATE TABLE component_body_states (
  entity_id TEXT PRIMARY KEY NOT NULL REFERENCES entities(entity_id),
  energy REAL NOT NULL CHECK(energy BETWEEN 0 AND 1),
  fatigue REAL NOT NULL CHECK(fatigue BETWEEN 0 AND 1),
  hydration REAL NOT NULL CHECK(hydration BETWEEN 0 AND 1),
  health REAL NOT NULL CHECK(health BETWEEN 0 AND 1),
  updated_at INTEGER NOT NULL
);

CREATE TABLE component_nutrition_states (
  entity_id TEXT PRIMARY KEY NOT NULL REFERENCES entities(entity_id),
  energy_gain REAL NOT NULL CHECK(energy_gain BETWEEN 0 AND 1),
  hydration_gain REAL NOT NULL DEFAULT 0 CHECK(hydration_gain BETWEEN 0 AND 1),
  servings REAL NOT NULL CHECK(servings >= 0),
  taste TEXT NOT NULL,
  edible INTEGER NOT NULL CHECK(edible IN (0,1)),
  updated_at INTEGER NOT NULL
);

CREATE TABLE component_container_states (
  entity_id TEXT PRIMARY KEY NOT NULL REFERENCES entities(entity_id),
  capacity_cm3 REAL NOT NULL CHECK(capacity_cm3 > 0),
  is_open INTEGER NOT NULL CHECK(is_open IN (0,1)),
  updated_at INTEGER NOT NULL
);

CREATE TABLE component_surface_states (
  entity_id TEXT PRIMARY KEY NOT NULL REFERENCES entities(entity_id),
  area_cm2 REAL NOT NULL CHECK(area_cm2 > 0),
  max_load_g REAL NOT NULL CHECK(max_load_g > 0),
  updated_at INTEGER NOT NULL
);

CREATE TABLE component_biological_states (
  entity_id TEXT PRIMARY KEY NOT NULL REFERENCES entities(entity_id),
  growth REAL NOT NULL CHECK(growth BETWEEN 0 AND 1),
  hydration REAL NOT NULL CHECK(hydration BETWEEN 0 AND 1),
  alive INTEGER NOT NULL CHECK(alive IN (0,1)),
  updated_at INTEGER NOT NULL
);

CREATE TABLE component_information_states (
  entity_id TEXT PRIMARY KEY NOT NULL REFERENCES entities(entity_id),
  knowledge_source_id TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE component_thermal_states (
  entity_id TEXT PRIMARY KEY NOT NULL REFERENCES entities(entity_id),
  temperature_c REAL NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE component_material_states (
  entity_id TEXT PRIMARY KEY NOT NULL REFERENCES entities(entity_id),
  material_kind TEXT NOT NULL,
  hardness REAL NOT NULL CHECK(hardness BETWEEN 0 AND 1),
  combustible INTEGER NOT NULL CHECK(combustible IN (0,1)),
  updated_at INTEGER NOT NULL
);

CREATE TABLE component_mobility_states (
  entity_id TEXT PRIMARY KEY NOT NULL REFERENCES entities(entity_id),
  speed_mps REAL NOT NULL CHECK(speed_mps > 0),
  mode TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE component_manipulator_states (
  entity_id TEXT PRIMARY KEY NOT NULL REFERENCES entities(entity_id),
  capacity_count INTEGER NOT NULL CHECK(capacity_count >= 0),
  max_load_g REAL NOT NULL CHECK(max_load_g >= 0),
  updated_at INTEGER NOT NULL
);

CREATE TABLE agents (
  agent_id TEXT PRIMARY KEY NOT NULL,
  entity_id TEXT NOT NULL UNIQUE REFERENCES entities(entity_id),
  personality_key TEXT NOT NULL,
  world_id TEXT NOT NULL
);

CREATE TABLE agent_belief_states (
  agent_id TEXT NOT NULL REFERENCES agents(agent_id),
  subject_id TEXT NOT NULL,
  predicate TEXT NOT NULL,
  value_type TEXT NOT NULL CHECK(value_type IN ('text','real','bool','null')),
  value_text TEXT,
  value_real REAL,
  value_bool INTEGER,
  confidence REAL NOT NULL CHECK(confidence BETWEEN 0 AND 1),
  observed_at INTEGER NOT NULL,
  source TEXT NOT NULL CHECK(source IN ('perception','inference','testimony','memory')),
  source_ref TEXT,
  location_id TEXT,
  PRIMARY KEY(agent_id,subject_id,predicate),
  CHECK((value_type='text' AND value_text IS NOT NULL AND value_real IS NULL AND value_bool IS NULL) OR (value_type='real' AND value_text IS NULL AND value_real IS NOT NULL AND value_bool IS NULL) OR (value_type='bool' AND value_text IS NULL AND value_real IS NULL AND value_bool IS NOT NULL AND value_bool IN (0,1)) OR (value_type='null' AND value_text IS NULL AND value_real IS NULL AND value_bool IS NULL))
);

CREATE TABLE agent_preference_states (
  agent_id TEXT NOT NULL REFERENCES agents(agent_id),
  feature_key TEXT NOT NULL,
  value REAL NOT NULL CHECK(value BETWEEN -1 AND 1),
  updated_at INTEGER NOT NULL,
  PRIMARY KEY(agent_id,feature_key)
);

CREATE TABLE agent_satisfaction_states (
  agent_id TEXT PRIMARY KEY NOT NULL REFERENCES agents(agent_id),
  exploration REAL NOT NULL CHECK(exploration BETWEEN 0 AND 1),
  social REAL NOT NULL CHECK(social BETWEEN 0 AND 1),
  updated_at INTEGER NOT NULL
);

CREATE TABLE agent_emotion_states (
  agent_id TEXT PRIMARY KEY NOT NULL REFERENCES agents(agent_id),
  joy REAL NOT NULL CHECK(joy BETWEEN 0 AND 1),
  sadness REAL NOT NULL CHECK(sadness BETWEEN 0 AND 1),
  fear REAL NOT NULL CHECK(fear BETWEEN 0 AND 1),
  anger REAL NOT NULL CHECK(anger BETWEEN 0 AND 1),
  surprise REAL NOT NULL CHECK(surprise BETWEEN 0 AND 1),
  updated_at INTEGER NOT NULL
);

CREATE TABLE agent_intentions (
  agent_id TEXT PRIMARY KEY NOT NULL REFERENCES agents(agent_id),
  intention_id TEXT NOT NULL UNIQUE,
  goal_json TEXT NOT NULL CHECK(goal_json IS NULL OR json_valid(goal_json)),
  current_step INTEGER NOT NULL CHECK(current_step >= 0),
  started_at INTEGER NOT NULL,
  step_started_at INTEGER,
  step_ends_at INTEGER,
  status TEXT NOT NULL CHECK(status IN ('running','suspended','completed','failed')),
  expected_outcome_json TEXT CHECK(expected_outcome_json IS NULL OR json_valid(expected_outcome_json)),
  selection TEXT NOT NULL CHECK(selection IN ('complete','partial','wait')),
  CHECK((step_started_at IS NULL AND step_ends_at IS NULL) OR (step_started_at IS NOT NULL AND step_ends_at IS NOT NULL AND step_ends_at > step_started_at))
);

CREATE TABLE agent_plan_operations (
  intention_id TEXT NOT NULL REFERENCES agent_intentions(intention_id) ON DELETE CASCADE,
  step INTEGER NOT NULL CHECK(step >= 0),
  operation_kind TEXT NOT NULL CHECK(operation_kind IN ('move','grasp','place','consume','observe','read','rest','wait')),
  args_json TEXT NOT NULL CHECK(args_json IS NULL OR json_valid(args_json)),
  schema_version INTEGER NOT NULL,
  PRIMARY KEY(intention_id,step),
  CHECK(schema_version=1)
);

CREATE TABLE agent_commitments (
  id TEXT PRIMARY KEY NOT NULL,
  agent_id TEXT NOT NULL REFERENCES agents(agent_id),
  starts_at INTEGER NOT NULL,
  ends_at INTEGER NOT NULL,
  location_id TEXT REFERENCES spaces(space_id),
  purpose TEXT NOT NULL,
  importance REAL NOT NULL CHECK(importance BETWEEN 0 AND 1),
  status TEXT NOT NULL CHECK(status IN ('pending','active','completed','missed','cancelled')),
  missed_reason TEXT CHECK(missed_reason IN ('no_attendance','no_rest','incomplete_rest','no_evidence')),
  CHECK(ends_at > starts_at)
);

CREATE TABLE agent_activities (
  id TEXT PRIMARY KEY NOT NULL,
  agent_id TEXT NOT NULL REFERENCES agents(agent_id),
  occurred_at INTEGER NOT NULL,
  sequence INTEGER NOT NULL CHECK(sequence >= 0),
  type TEXT NOT NULL CHECK(type IN ('action','perception','decision','experience','summary')),
  kind TEXT NOT NULL,
  location_id TEXT,
  target_id TEXT,
  subject_label TEXT,
  payload_json TEXT NOT NULL CHECK(payload_json IS NULL OR json_valid(payload_json)),
  schema_version INTEGER NOT NULL,
  cause_activity_id TEXT,
  details_json TEXT CHECK(details_json IS NULL OR json_valid(details_json)),
  commit_id INTEGER NOT NULL REFERENCES simulation_commits(id),
  UNIQUE(agent_id,occurred_at,sequence),
  CHECK(schema_version=1)
);

CREATE TABLE agent_state_history (
  id TEXT PRIMARY KEY NOT NULL,
  agent_id TEXT NOT NULL REFERENCES agents(agent_id),
  occurred_at INTEGER NOT NULL,
  state_type TEXT NOT NULL CHECK(state_type IN ('preference','emotion','satisfaction')),
  state_key TEXT NOT NULL,
  before_value REAL,
  after_value REAL NOT NULL,
  activity_id TEXT,
  commit_id INTEGER NOT NULL REFERENCES simulation_commits(id)
);

CREATE TABLE memories (
  id TEXT PRIMARY KEY NOT NULL,
  agent_id TEXT NOT NULL REFERENCES agents(agent_id),
  type TEXT NOT NULL CHECK(type IN ('experience','knowledge','skill')),
  content_json TEXT NOT NULL CHECK(content_json IS NULL OR json_valid(content_json)),
  schema_version INTEGER NOT NULL,
  importance REAL NOT NULL CHECK(importance BETWEEN 0 AND 1),
  occurred_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  expires_at INTEGER,
  CHECK(schema_version=1),
  CHECK(expires_at IS NULL OR expires_at >= created_at)
);

CREATE TABLE memory_tags (
  memory_id TEXT NOT NULL REFERENCES memories(id) ON DELETE CASCADE,
  tag TEXT NOT NULL,
  PRIMARY KEY(memory_id,tag)
);

CREATE TABLE experience_stats (
  agent_id TEXT NOT NULL REFERENCES agents(agent_id),
  feature_key TEXT NOT NULL,
  count INTEGER NOT NULL CHECK(count > 0),
  mean REAL NOT NULL CHECK(mean BETWEEN -1 AND 1),
  last_occurred_at INTEGER NOT NULL,
  PRIMARY KEY(agent_id,feature_key)
);

CREATE TABLE messages (
  id TEXT PRIMARY KEY NOT NULL,
  agent_id TEXT NOT NULL REFERENCES agents(agent_id),
  conversation_id TEXT NOT NULL,
  sender_id TEXT NOT NULL,
  direction TEXT NOT NULL CHECK(direction IN ('incoming','outgoing')),
  content TEXT NOT NULL,
  occurred_at INTEGER NOT NULL,
  received_at INTEGER NOT NULL,
  reply_to_id TEXT,
  external_scope TEXT,
  external_id TEXT,
  status TEXT NOT NULL CHECK(status IN ('accepted','queued','delivered','failed')),
  used_fact_ids_json TEXT CHECK(used_fact_ids_json IS NULL OR json_valid(used_fact_ids_json)),
  UNIQUE(external_scope,external_id),
  CHECK((external_scope IS NULL AND external_id IS NULL) OR (external_scope IS NOT NULL AND external_id IS NOT NULL))
);

CREATE TABLE pending_events (
  id TEXT PRIMARY KEY NOT NULL,
  world_id TEXT NOT NULL,
  agent_id TEXT REFERENCES agents(agent_id),
  ingress_order INTEGER NOT NULL CHECK(ingress_order > 0),
  type TEXT NOT NULL CHECK(type IN ('voice_request','message_received','external_observation','simulation_requested')),
  occurred_at INTEGER,
  received_at INTEGER NOT NULL,
  payload_json TEXT NOT NULL CHECK(payload_json IS NULL OR json_valid(payload_json)),
  schema_version INTEGER NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('pending','processing','completed','failed')),
  stage TEXT NOT NULL CHECK(stage IN ('transcribing','ready','thinking','terminal')),
  attempt_count INTEGER NOT NULL CHECK(attempt_count >= 0),
  processing_started_at INTEGER,
  lease_until INTEGER,
  fencing_token INTEGER NOT NULL CHECK(fencing_token >= 0),
  expected_commit_id INTEGER REFERENCES simulation_commits(id),
  processed_at INTEGER,
  result_message_id TEXT,
  error_code TEXT,
  retryable INTEGER NOT NULL CHECK(retryable IN (0,1)),
  audio_sha256 TEXT,
  UNIQUE(world_id,ingress_order),
  CHECK(schema_version=1),
  CHECK(occurred_at IS NOT NULL OR (type='voice_request' AND stage IN ('transcribing','terminal')))
);

CREATE INDEX idx_world_region_states_0 ON world_region_states(region_id,occurred_at DESC,commit_id DESC);
CREATE INDEX idx_simulation_commits_1 ON simulation_commits(world_id,id DESC);
CREATE INDEX idx_entity_relations_2 ON entity_relations(object_id);
CREATE INDEX idx_agent_activities_3 ON agent_activities(agent_id,type,occurred_at);
CREATE INDEX idx_agent_state_history_4 ON agent_state_history(agent_id,state_type,state_key,occurred_at);
CREATE INDEX idx_memories_5 ON memories(agent_id,type,created_at);
CREATE INDEX idx_memories_6 ON memories(expires_at);
CREATE INDEX idx_memory_tags_7 ON memory_tags(tag,memory_id);
CREATE INDEX idx_messages_8 ON messages(conversation_id,occurred_at);
CREATE INDEX idx_pending_events_9 ON pending_events(world_id,status,occurred_at,ingress_order);
CREATE TABLE runtime_configuration (
  world_id TEXT PRIMARY KEY,
  config_json TEXT NOT NULL CHECK(json_valid(config_json)),
  schema_version INTEGER NOT NULL CHECK(schema_version=1)
);
CREATE TABLE runtime_state (
  world_id TEXT PRIMARY KEY REFERENCES runtime_configuration(world_id),
  commit_id INTEGER NOT NULL REFERENCES simulation_commits(id),
  requested_target INTEGER NOT NULL CHECK(requested_target >= 0),
  retry_at INTEGER,
  replan_pending INTEGER NOT NULL CHECK(replan_pending IN (0,1)),
  schedule_goals_json TEXT NOT NULL CHECK(json_valid(schedule_goals_json)),
  evidence_json TEXT NOT NULL CHECK(json_valid(evidence_json))
);
CREATE TABLE runtime_supplies (
  entity_id TEXT PRIMARY KEY REFERENCES entities(entity_id),
  occurred_at INTEGER NOT NULL,
  servings REAL NOT NULL CHECK(servings > 0),
  commit_id INTEGER NOT NULL REFERENCES simulation_commits(id)
);
`);
}
