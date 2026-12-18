import { initializeRuntime, type RuntimeState } from "../application/simulation-runtime.js";
import { previousRuntimeRulesVersion, learningRuntimeRulesVersion, runtimeRulesVersion, type RuntimeConfig } from "../application/runtime-config.js";
import type { RegionState } from "../domain/global-world.js";
import { daySeconds, realTime, worldTime, type RealTime, type WorldTime } from "../domain/time.js";
import { ensureAgent, loadAgent, saveAgent, saveLearning } from "./runtime-agent-storage.js";
import { loadLocal, saveLocal } from "./runtime-local-storage.js";
import { bool, json, number, text, type Row } from "./runtime-sqlite-rows.js";
import migrate from "./runtime-migrations/0001-runtime.js";
import migrateLearning from "./runtime-migrations/0002-learning.js";
import migrateMemory from "./runtime-migrations/0003-memory.js";
import { eraseSourceRecords, expireHistory, loadMemory, saveMemory, searchMemory } from "./runtime-memory-storage.js";
import type { MemoryQuery } from "../domain/runtime-memory.js";

type Storage = Pick<DurableObjectStorage, "sql" | "transactionSync">;
export type RuntimeTrigger = "seed" | "batch" | "device_open" | "recovery";
export interface RuntimeCheckpoint {
  worldId: string;
  commitId: number;
  simulatedTo: WorldTime;
  committedAt: RealTime;
  requestedTarget: WorldTime;
  rulesVersion: string;
  rngState: number;
  phase: "settled";
}

export interface StoredRuntime {
  checkpoint: RuntimeCheckpoint;
  config: RuntimeConfig;
  state: RuntimeState;
}

export class SqliteRuntime {
  constructor(private readonly storage: Storage) {
    storage.transactionSync(() => {
      const sql = storage.sql;
      sql.exec("CREATE TABLE IF NOT EXISTS schema_version (version INTEGER PRIMARY KEY)");
      const versions = sql.exec<Row>("SELECT version FROM schema_version").toArray();
      if (!versions.length) {
        migrate(sql);
        sql.exec("INSERT INTO schema_version VALUES (1)");
      } else if (versions.length !== 1 || ![1, 2, 3].includes(number(versions[0], "version"))) {
        throw new Error("Unsupported runtime schema");
      }
      if (!versions.length || number(versions[0], "version") === 1) {
        migrateLearning(sql);
        sql.exec("UPDATE schema_version SET version=2");
      }
      if (!versions.length || number(versions[0], "version") <= 2) {
        migrateMemory(sql);
        sql.exec("UPDATE schema_version SET version=3");
      }
    });
  }

  private current(worldId: string): Row | undefined {
    const data = this.storage.sql.exec<Row>(`SELECT r.*, c.simulated_to,c.committed_at,c.rules_version,c.rng_state,c.phase
      FROM runtime_state r JOIN simulation_commits c ON c.id=r.commit_id`).toArray();
    if (!data.length) return undefined;
    if (data.length !== 1 || data[0].world_id !== worldId) throw new Error("Runtime world identifier mismatch");
    return data[0];
  }

  private checkpoint(worldId: string, row: Row): RuntimeCheckpoint {
    const rulesVersion = text(row, "rules_version");
    if (![previousRuntimeRulesVersion, learningRuntimeRulesVersion, runtimeRulesVersion].includes(rulesVersion) || row.phase !== "settled") throw new Error("Unsupported runtime checkpoint");
    const simulatedTo = worldTime(number(row, "simulated_to"));
    const requestedTarget = worldTime(number(row, "requested_target"));
    if (requestedTarget < simulatedTo) throw new Error("Runtime target precedes cursor");
    return {
      worldId, commitId: number(row, "commit_id"), simulatedTo, requestedTarget, rulesVersion,
      committedAt: realTime(number(row, "committed_at")), rngState: number(row, "rng_state"), phase: "settled",
    };
  }

  open(worldId: string, now: RealTime): StoredRuntime {
    const row = this.current(worldId);
    if (!row) {
      // Pure initialization and planning happen before the short SQL transaction.
      const { config, state } = initializeRuntime();
      this.commit(worldId, null, config, state, state.execution.at, "seed", now, 1, 0);
      return this.open(worldId, now);
    }
    const checkpoint = this.checkpoint(worldId, row);
    const sql = this.storage.sql;
    const configRow = sql.exec<Row>("SELECT * FROM runtime_configuration WHERE world_id=?", worldId).one();
    const config = json<RuntimeConfig>(configRow, "config_json");
    if (number(configRow, "schema_version") !== 1 || config.rulesVersion !== runtimeRulesVersion) {
      throw new Error("Unsupported runtime configuration");
    }
    const regionRow = sql.exec<Row>(`SELECT s.* FROM world_region_states s
      JOIN world_regions r USING(region_id) WHERE r.world_id=?
      ORDER BY occurred_at DESC,commit_id DESC LIMIT 1`, worldId).one();
    const region: RegionState = {
      regionId: text(regionRow, "region_id"), occurredAt: worldTime(number(regionRow, "occurred_at")),
      weather: text(regionRow, "weather") as RegionState["weather"], temperatureC: number(regionRow, "temperature_c"),
      magicDensity: number(regionRow, "magic_density"), nextWeatherAt: worldTime(number(regionRow, "next_weather_at")),
    };
    if (region.occurredAt > checkpoint.simulatedTo || region.nextWeatherAt! <= checkpoint.simulatedTo) {
      throw new Error("Inconsistent regional cursor");
    }
    const { running, ...agent } = loadAgent(sql, worldId);
    if (running && (running.startedAt > checkpoint.simulatedTo || running.endsAt <= checkpoint.simulatedTo)) {
      throw new Error("Inconsistent operation cursor");
    }
    const state: RuntimeState = {
      ...agent,
      execution: { at: checkpoint.simulatedTo, rngState: checkpoint.rngState, region,
        local: loadLocal(sql, worldId, config.knowledgeSources), running, operationHistory: [], regionHistory: [] },
      retryAt: row.retry_at === null ? null : worldTime(number(row, "retry_at")),
      replanPending: bool(row, "replan_pending"),
      evidence: json<RuntimeState["evidence"]>(row, "evidence_json"),
      scheduleGoals: json<RuntimeState["scheduleGoals"]>(row, "schedule_goals_json"),
      memory: loadMemory(sql, agent.belief.agentId, checkpoint.simulatedTo, row),
      activities: [], supplies: [],
    };
    return { checkpoint, config, state };
  }

  commit(
    worldId: string, expectedCommitId: number | null, config: RuntimeConfig, state: RuntimeState,
    requestedTarget: WorldTime, trigger: RuntimeTrigger, now: RealTime, processedEvents: number, durationMs: number,
  ): RuntimeCheckpoint {
    return this.storage.transactionSync(() => {
      const sql = this.storage.sql;
      const current = this.current(worldId);
      const previous = current && this.checkpoint(worldId, current);
      if ((previous?.commitId ?? null) !== expectedCommitId) throw new Error("Runtime checkpoint conflict");
      const at = state.execution.at;
      if (at < (previous?.simulatedTo ?? at) || requestedTarget < at ||
          requestedTarget < (previous?.requestedTarget ?? at)) throw new Error("Runtime cursor would move backwards");
      if (!previous) {
        sql.exec("INSERT INTO runtime_configuration VALUES (?, ?, 1)", worldId, JSON.stringify(config));
        sql.exec("INSERT INTO world_regions VALUES (?, ?, ?, ?)", state.execution.region.regionId, worldId,
          state.execution.region.regionId, config.rulesVersion);
      }
      const { id: commitId } = sql.exec<{ id: number }>(`INSERT INTO simulation_commits
        (world_id,simulated_from,simulated_to,committed_at,trigger,rng_state,rules_version,phase,event_count,duration_ms)
        VALUES (?,?,?,?,?,?,?,'settled',?,?) RETURNING id`,
      worldId, previous?.simulatedTo ?? at, at, now, trigger, state.execution.rngState, config.rulesVersion,
      processedEvents, durationMs).one();
      for (const region of state.execution.regionHistory) {
        sql.exec("INSERT INTO world_region_states VALUES (?,?,?,?,?,?,?)", region.regionId, region.occurredAt,
          commitId, region.weather, region.temperatureC, region.magicDensity, region.nextWeatherAt);
      }
      saveLocal(sql, worldId, state.execution.region.regionId, state.execution.local, at);
      for (const supply of state.supplies) {
        sql.exec("INSERT INTO runtime_supplies VALUES (?,?,?,?)", supply.entityId, supply.at, supply.servings, commitId);
      }
      ensureAgent(sql, worldId, state);
      this.appendActivities(state, commitId);
      saveAgent(sql, state);
      saveLearning(sql, state, commitId);
      for (const memory of Object.values(state.memory.pending)) saveMemory(sql, memory);
      const boundary = worldTime(Math.floor(at / daySeconds) * daySeconds);
      if (previous && previous.simulatedTo < boundary) expireHistory(sql, state.belief.agentId, boundary);
      sql.exec(`INSERT INTO runtime_state (world_id,commit_id,requested_target,retry_at,replan_pending,schedule_goals_json,evidence_json,memory_highlights_json,memory_trace_json)
        VALUES (?,?,?,?,?,?,?,?,?) ON CONFLICT(world_id) DO UPDATE SET commit_id=excluded.commit_id,
        requested_target=excluded.requested_target,retry_at=excluded.retry_at,replan_pending=excluded.replan_pending,
        schedule_goals_json=excluded.schedule_goals_json,evidence_json=excluded.evidence_json,memory_highlights_json=excluded.memory_highlights_json,memory_trace_json=excluded.memory_trace_json`,
      worldId, commitId, requestedTarget, state.retryAt, Number(state.replanPending), JSON.stringify(state.scheduleGoals), JSON.stringify(state.evidence),
      JSON.stringify(state.memory.highlights), JSON.stringify(state.memory.trace));
      return {
        worldId, commitId, simulatedTo: at, requestedTarget, committedAt: now, rulesVersion: config.rulesVersion,
        rngState: state.execution.rngState, phase: "settled",
      };
    });
  }

  private appendActivities(state: RuntimeState, commitId: number) {
    const sql = this.storage.sql;
    const agentId = state.belief.agentId;
    const last = sql.exec<Row>(`SELECT occurred_at,sequence FROM agent_activities WHERE agent_id=?
      ORDER BY occurred_at DESC,sequence DESC LIMIT 1`, agentId).toArray()[0];
    let at = last ? number(last, "occurred_at") : -1;
    let sequence = last ? number(last, "sequence") : -1;
    const operations = new Map<string, string>();
    for (const activity of state.activities) {
      if (activity.at < at) throw new Error("Runtime activities out of order");
      if (activity.at !== at) {
        at = activity.at;
        sequence = -1;
        operations.clear();
      }
      sequence++;
      const id = activity.id ?? `${agentId}:${at}:${sequence}`;
      const operationId = activity.payload.operationId;
      if (activity.type === "action" && typeof operationId === "string") operations.set(operationId, id);
      let cause = typeof activity.payload.causeOperationId === "string" ? operations.get(activity.payload.causeOperationId) : undefined;
      const detail = activity.details;
      const locationId = detail && "agentId" in detail && "fact" in detail ? detail.fact.locationId : activity.payload.locationId;
      if (activity.type === "experience") {
        if (!detail || !("experience" in detail) || detail.experience.id !== id ||
            !activity.fingerprint || state.learning.newReceipts[id] !== activity.fingerprint) {
          throw new Error("Experience receipt mismatch");
        }
        cause = detail.experience.causeActivityIds[0];
      }
      sql.exec(`INSERT INTO agent_activities
        (id,agent_id,occurred_at,sequence,type,kind,location_id,target_id,subject_label,payload_json,schema_version,cause_activity_id,details_json,commit_id,experience_fingerprint)
        VALUES (?,?,?,?,?,?,?,?,?,?,1,?,?,?,?)`,
      id, agentId, at, sequence, activity.type, activity.kind,
      typeof locationId === "string" ? locationId : null,
      detail && "operation" in detail && "targetId" in detail.operation ? detail.operation.targetId : null,
      typeof activity.payload.subjectLabel === "string" ? activity.payload.subjectLabel : null,
      JSON.stringify(activity.payload), cause ?? null, detail ? JSON.stringify(detail) : null, commitId, activity.fingerprint ?? null);
    }
  }

  memories(agentId: string, query: MemoryQuery, at: WorldTime) {
    return searchMemory(this.storage.sql, agentId, query, at);
  }

  eraseSources(agentId: string, sourceIds: readonly string[]) {
    this.storage.transactionSync(() => eraseSourceRecords(this.storage.sql, agentId, sourceIds));
  }

  activities(limit: number, offset = 0) {
    return this.storage.sql.exec<Row>(`SELECT id,occurred_at,sequence,type,kind,payload_json
      FROM agent_activities ORDER BY occurred_at,sequence LIMIT ? OFFSET ?`, limit, offset).toArray().map(row => ({
      id: text(row, "id"), at: number(row, "occurred_at"), sequence: number(row, "sequence"),
      type: text(row, "type"), kind: text(row, "kind"), payload: json<Record<string, unknown>>(row, "payload_json"),
    }));
  }
}
