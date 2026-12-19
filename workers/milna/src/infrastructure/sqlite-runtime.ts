import { scheduledSituation } from "../application/scheduled-life.js";
import { initializeRuntime, type RuntimeState } from "../application/simulation-runtime.js";
import { deviceRuntimeSeed, previousRuntimeRulesVersion, learningRuntimeRulesVersion, memoryRuntimeRulesVersion, runtimeRulesVersion, type RuntimeConfig } from "../application/runtime-config.js";
import type { RegionState } from "../domain/global-world.js";
import { daySeconds, realTime, worldTime, type RealTime, type WorldTime } from "../domain/time.js";
import { ensureAgent, loadAgent, saveAgent, saveLearning } from "./runtime-agent-storage.js";
import { loadLocal, saveLocal } from "./runtime-local-storage.js";
import { bool, json, number, text, type Row } from "./runtime-sqlite-rows.js";
import migrate from "./runtime-migrations/0001-runtime.js";
import migrateLearning from "./runtime-migrations/0002-learning.js";
import migrateMemory from "./runtime-migrations/0003-memory.js";
import migrateConversation from "./runtime-migrations/0004-conversation.js";
import migrateModelMetrics from "./runtime-migrations/0005-model-metrics.js";
import migrateRoutineOperation from "./runtime-migrations/0007-routine-operation.js";
import migrateLatestPerceptions from "./runtime-migrations/0006-latest-perceptions.js";
import { saveLatestPerception } from "./runtime-perception-storage.js";
import type { ModelCall } from "../application/structured-model.js";
import { eraseSourceRecords, expireHistory, loadMemory, saveMemory, searchMemory } from "./runtime-memory-storage.js";
import { rememberKnowledge, normalizeTags, type MemoryQuery, type RuntimeMemory } from "../domain/runtime-memory.js";
import { stableId } from "../domain/experience-learning.js";
import { subjectiveState } from "../domain/subjective-state.js";
import { raunaDate } from "../domain/time.js";
import { learnConversation, type ConversationContext, type ConversationInput, type RuntimeReply, type TestimonyClaim } from "../application/runtime-conversation.js";
import { acceptConversation, acceptTranscript, beginTranscription, checkLease, claimConversation, conversationHistory, conversationMessages, conversationResult, finishConversation,
  nextConversation, recentActivities, releaseAttempt, failTranscription, voiceResult, pendingVoiceRequests, type ConversationLease, type TranscriptionLease, type VoiceIdentity } from "./runtime-conversation-storage.js";
import { correctKnowledge, reinforceSharedMemory } from "./runtime-memory-storage.js";

type Storage = Pick<DurableObjectStorage, "sql" | "transactionSync">;
export type RuntimeTrigger = "seed" | "batch" | "device_open" | "recovery" | "conversation";
export interface RuntimeCheckpoint {
  worldId: string;
  commitId: number;
  simulatedTo: WorldTime;
  committedAt: RealTime;
  requestedTarget: WorldTime;
  rulesVersion: string;
  rngState: number;
  phase: "settled" | "conversation_barrier";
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
      } else if (versions.length !== 1 || ![1, 2, 3, 4, 5, 6, 7].includes(number(versions[0], "version"))) {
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
      if (!versions.length || number(versions[0], "version") <= 3) {
        migrateConversation(sql);
        sql.exec("UPDATE schema_version SET version=4");
      }
      if (!versions.length || number(versions[0], "version") <= 4) {
        migrateModelMetrics(sql);
        sql.exec("UPDATE schema_version SET version=5");
      }
      if (!versions.length || number(versions[0], "version") <= 5) {
        migrateLatestPerceptions(sql);
        sql.exec("UPDATE schema_version SET version=6");
      }
      if (!versions.length || number(versions[0], "version") <= 6) {
        migrateRoutineOperation(sql);
        sql.exec("UPDATE schema_version SET version=7");
      }
    });
  }

  createdAt(): number | undefined {
    const row = this.storage.sql.exec<Row>("SELECT MIN(committed_at) AS at FROM simulation_commits").one();
    return row.at === null ? undefined : number(row, "at");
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
    if (![previousRuntimeRulesVersion, learningRuntimeRulesVersion, memoryRuntimeRulesVersion, runtimeRulesVersion].includes(rulesVersion) || (row.phase !== "settled" && row.phase !== "conversation_barrier")) throw new Error("Unsupported runtime checkpoint");
    const simulatedTo = worldTime(number(row, "simulated_to"));
    const requestedTarget = worldTime(number(row, "requested_target"));
    if (requestedTarget < simulatedTo) throw new Error("Runtime target precedes cursor");
    return {
      worldId, commitId: number(row, "commit_id"), simulatedTo, requestedTarget, rulesVersion,
      committedAt: realTime(number(row, "committed_at")), rngState: number(row, "rng_state"), phase: row.phase,
    };
  }

  open(worldId: string, now: RealTime, seedDayOffset = 0, device = false): StoredRuntime {
    const row = this.current(worldId);
    if (!row) {
      // Pure initialization and planning happen before the short SQL transaction.
      const { config, state } = initializeRuntime(seedDayOffset, device ? deviceRuntimeSeed() : undefined);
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
    const ordinal = sql.exec<Row>(`SELECT COALESCE(MAX(sequence)+1,0) AS next_sequence,
      COUNT(CASE WHEN type='decision' AND kind='select' THEN 1 END) AS decisions
      FROM agent_activities WHERE agent_id=? AND occurred_at=?`, agent.belief.agentId, checkpoint.simulatedTo).one();
    const conversationBoundary = row.conversation_boundary_json === null ? null : json<RuntimeState["conversationBoundary"]>(row, "conversation_boundary_json");
    if ((checkpoint.phase === "conversation_barrier") !== !!conversationBoundary) throw new Error("Inconsistent conversation barrier");
    const state: RuntimeState = {
      activityBase: { at: checkpoint.simulatedTo, sequence: number(ordinal, "next_sequence"), decisions: number(ordinal, "decisions") },
      conversationBoundary,
      ...(row.scheduled_wear === null ? {} : { scheduledWear: text(row, "scheduled_wear") }),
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
    finalize?: (sql: SqlStorage, commitId: number) => void,
  ): RuntimeCheckpoint {
    return this.storage.transactionSync(() => {
      const sql = this.storage.sql;
      const current = this.current(worldId);
      const previous = current && this.checkpoint(worldId, current);
      if ((previous?.commitId ?? null) !== expectedCommitId) throw new Error("Runtime checkpoint conflict");
      const at = state.execution.at;
      if (at < (previous?.simulatedTo ?? at) || requestedTarget < at ||
          requestedTarget < (previous?.requestedTarget ?? at)) throw new Error("Runtime cursor would move backwards");
      if (previous?.phase === "conversation_barrier" && (at !== previous.simulatedTo || trigger !== "conversation")) {
        throw new Error("Conversation barrier blocks simulation");
      }
      const pending = sql.exec<Row>(`SELECT occurred_at FROM pending_events WHERE world_id=? AND type IN ('message_received','voice_request') AND occurred_at IS NOT NULL
        AND status IN ('pending','processing') ORDER BY occurred_at,ingress_order LIMIT 1`, worldId).toArray()[0];
      if (pending && (at > number(pending, "occurred_at") ||
          at === number(pending, "occurred_at") && !state.conversationBoundary && !finalize)) throw new Error("Pending conversation must be processed at its effective time");
      const phase = state.conversationBoundary ? "conversation_barrier" : "settled";
      if (!previous) {
        sql.exec("INSERT INTO runtime_configuration VALUES (?, ?, 1)", worldId, JSON.stringify(config));
        sql.exec("INSERT INTO world_regions VALUES (?, ?, ?, ?)", state.execution.region.regionId, worldId,
          state.execution.region.regionId, config.rulesVersion);
      }
      const { id: commitId } = sql.exec<{ id: number }>(`INSERT INTO simulation_commits
        (world_id,simulated_from,simulated_to,committed_at,trigger,rng_state,rules_version,phase,event_count,duration_ms)
        VALUES (?,?,?,?,?,?,?,?,?,?) RETURNING id`,
      worldId, previous?.simulatedTo ?? at, at, now, trigger, state.execution.rngState, config.rulesVersion,
      phase, processedEvents, durationMs).one();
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
      sql.exec(`INSERT INTO runtime_state (world_id,commit_id,requested_target,retry_at,replan_pending,schedule_goals_json,evidence_json,memory_highlights_json,memory_trace_json,conversation_boundary_json,scheduled_wear)
        VALUES (?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(world_id) DO UPDATE SET commit_id=excluded.commit_id,
        requested_target=excluded.requested_target,retry_at=excluded.retry_at,replan_pending=excluded.replan_pending,
        schedule_goals_json=excluded.schedule_goals_json,evidence_json=excluded.evidence_json,memory_highlights_json=excluded.memory_highlights_json,memory_trace_json=excluded.memory_trace_json,conversation_boundary_json=excluded.conversation_boundary_json,scheduled_wear=excluded.scheduled_wear`,
      worldId, commitId, requestedTarget, state.retryAt, Number(state.replanPending), JSON.stringify(state.scheduleGoals), JSON.stringify(state.evidence),
      JSON.stringify(state.memory.highlights), JSON.stringify(state.memory.trace), state.conversationBoundary ? JSON.stringify(state.conversationBoundary) : null, state.scheduledWear ?? null);
      finalize?.(sql, commitId);
      return {
        worldId, commitId, simulatedTo: at, requestedTarget, committedAt: now, rulesVersion: config.rulesVersion,
        rngState: state.execution.rngState, phase,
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
      if (activity.type === "perception" && detail && "agentId" in detail && "fact" in detail) {
        saveLatestPerception(sql, agentId, sequence, detail);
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

  requestTarget(worldId: string, target: WorldTime) {
    this.storage.transactionSync(() => this.storage.sql.exec("UPDATE runtime_state SET requested_target=max(requested_target,?) WHERE world_id=?", target, worldId));
  }

  acceptConversation(worldId: string, input: ConversationInput, desired: WorldTime, now: RealTime) {
    const stored = this.open(worldId, now);
    return this.storage.transactionSync(() => acceptConversation(this.storage.sql, worldId, stored.state.belief.agentId, input, desired, now));
  }

  beginTranscription(worldId: string, identity: VoiceIdentity, audioDigest: string, now: RealTime) {
    const stored = this.open(worldId, now);
    return this.storage.transactionSync(() => beginTranscription(this.storage.sql, worldId, stored.state.belief.agentId, identity, audioDigest, now));
  }

  acceptTranscript(worldId: string, lease: TranscriptionLease, transcript: string, desired: WorldTime, now: RealTime) {
    return this.storage.transactionSync(() => acceptTranscript(this.storage.sql, worldId, lease, transcript, desired, now));
  }

  failTranscription(worldId: string, lease: TranscriptionLease, code: string, now: RealTime) {
    this.storage.transactionSync(() => failTranscription(this.storage.sql, worldId, lease, code, now));
  }

  voiceResult(deviceId: string, requestId: string, now: RealTime) {
    return voiceResult(this.storage.sql, deviceId, requestId, now);
  }

  pendingVoiceRequests(worldId: string, now: RealTime) {
    return pendingVoiceRequests(this.storage.sql, worldId, now);
  }

  nextConversation(worldId: string) {
    return nextConversation(this.storage.sql, worldId);
  }

  conversationResult(deviceId: string, requestId: string) {
    return conversationResult(this.storage.sql, deviceId, requestId);
  }

  conversationHistory(worldId: string, deviceId: string, conversationId: string, now: RealTime) {
    const stored = this.open(worldId, now);
    return conversationHistory(this.storage.sql, stored.state.belief.agentId, deviceId, conversationId);
  }

  claimConversation(worldId: string, now: RealTime) {
    return this.storage.transactionSync(() => claimConversation(this.storage.sql, worldId, now));
  }

  releaseConversation(worldId: string, lease: ConversationLease, now: RealTime) {
    this.storage.transactionSync(() => releaseAttempt(this.storage.sql, worldId, lease, now));
  }

  conversationContext(worldId: string, lease: ConversationLease, now: RealTime): ConversationContext {
    checkLease(this.storage.sql, worldId, lease, now);
    const stored = this.open(worldId, now);
    const { state, config } = stored;
    const { message, recent, sender } = conversationMessages(this.storage.sql, lease.event);
    const running = state.execution.running;
    const subjective = subjectiveState(state.belief, { ...config.prior, preferences: state.preferences }, lease.event.at);
    // The current Belief store may still retain static claims. Conversational
    // recall must respect the lifetime of testimony memories even before their
    // next physical cleanup, and cannot resurrect them via the Belief DTO.
    const facts = subjective.facts.filter(fact => (!fact.subjectId.startsWith("person:") || fact.subjectId === `person:${sender}`) && (fact.source !== "testimony" || this.storage.sql.exec<Row>(`SELECT 1 FROM memories m
      JOIN memory_subjects s ON s.memory_id=m.id WHERE m.agent_id=? AND m.type='knowledge' AND s.subject_id=?
      AND (m.expires_at IS NULL OR m.expires_at>?) AND json_extract(m.content_json,'$.predicate')=?
      AND json_extract(m.content_json,'$.source')='testimony'
      AND json_extract(m.content_json,'$.value') IS json_extract(?,'$.value')
      AND json_type(m.content_json,'$.value')=json_type(?,'$.value') LIMIT 1`,
      state.belief.agentId, fact.subjectId, lease.event.at, fact.predicate,
      JSON.stringify({ value: fact.value }), JSON.stringify({ value: fact.value })).toArray().length > 0));
    return {
      turnId: lease.event.id, counterpartId: sender, message, recent, at: lease.event.at, date: raunaDate(lease.event.at),
      activities: recentActivities(this.storage.sql, state.belief.agentId, lease.event.at),
      subjective: { ...subjective, facts },
      personality: config.personality, emotions: state.emotions, satisfaction: state.satisfaction,
      running: running ? { kind: running.operation.kind, startedAt: running.startedAt, endsAt: running.endsAt } : null,
      memories: [], situation: scheduledSituation(state, config),
    };
  }

  conversationMemories(worldId: string, lease: ConversationLease, queries: readonly MemoryQuery[], now: RealTime) {
    checkLease(this.storage.sql, worldId, lease, now);
    const result = new Map<string, RuntimeMemory>();
    const { sender } = conversationMessages(this.storage.sql, lease.event);
    for (const query of queries.slice(0, 4)) {
      if (!query || typeof query !== "object" || query.tags && (!Array.isArray(query.tags) || query.tags.length > 20 ||
          query.tags.some(tag => typeof tag !== "string" || tag.length > 128)) ||
          query.subject !== undefined && (typeof query.subject !== "string" || query.subject.length > 128) ||
          query.type !== undefined && !["experience","knowledge","skill"].includes(query.type) ||
          [query.from, query.to].some(value => value !== undefined && (!Number.isSafeInteger(value) || value < 0)) ||
          query.from !== undefined && query.to !== undefined && query.from >= query.to) continue;
      const request = query.subject === "相手" ? { ...query, subject: `person:${sender}` } : query;
      if (request.subject?.startsWith("person:") && request.subject !== `person:${sender}`) continue;
      for (const memory of searchMemory(this.storage.sql, lease.event.agentId, request, lease.event.at, sender)) {
        const subjects = memory.content.type === "knowledge" ? [memory.content.subject] :
          memory.content.type === "experience" ? memory.content.subjects : [];
        if (subjects.some(subject => subject.startsWith("person:") && subject !== `person:${sender}`)) continue;
        if (!request.undated && result.size >= 8) break;
        result.set(memory.id, memory);
      }
    }
    return [...result.values()];
  }

  modelCalls(worldId: string, lease: ConversationLease, now: RealTime): ModelCall[] {
    const row = checkLease(this.storage.sql, worldId, lease, now);
    return json<ModelCall[]>(row, "model_calls_json");
  }

  recordModelCall(worldId: string, lease: ConversationLease, call: ModelCall, now: RealTime, index?: number): number {
    return this.storage.transactionSync(() => {
      const calls = this.modelCalls(worldId, lease, now);
      const position = index ?? calls.length;
      if (index !== undefined && calls[index]?.status !== "started") throw new Error("Model call already completed");
      calls[position] = call;
      this.storage.sql.exec("UPDATE pending_events SET model_calls_json=? WHERE id=?", JSON.stringify(calls), lease.event.id);
      return position;
    });
  }

  completeConversation(worldId: string, lease: ConversationLease, context: ConversationContext, reply: RuntimeReply, claims: readonly TestimonyClaim[], now: RealTime) {
    const sql = this.storage.sql;
    checkLease(sql, worldId, lease, now);
    const stored = this.open(worldId, now);
    if (!stored.state.conversationBoundary || context.turnId !== lease.event.id || context.at !== lease.event.at ||
        context.message.id !== lease.event.messageId) throw new Error("Conversation context mismatch");
    const { sender } = conversationMessages(sql, lease.event);
    const learned = learnConversation(stored.state, context, claims, sender);
    return this.commit(worldId, lease.commitId, stored.config, learned.state, stored.checkpoint.requestedTarget, "conversation", now, 0, 0, (sql, commitId) => {
      finishConversation(sql, worldId, lease, reply, now, commitId);
      for (const { content, correct } of learned.knowledge) {
        const previous = correct && sql.exec<Row>(`SELECT m.id FROM memories m JOIN memory_subjects s ON s.memory_id=m.id
          WHERE m.agent_id=? AND m.type='knowledge' AND s.subject_id=?
          AND json_extract(m.content_json,'$.predicate')=? AND json_extract(m.content_json,'$.source')='testimony'
          AND json_extract(m.content_json,'$.learnedFrom')=? ORDER BY m.created_at DESC,m.id LIMIT 1`,
        lease.event.agentId, content.subject, content.predicate, sender).toArray()[0];
        if (previous) correctKnowledge(sql, lease.event.agentId, text(previous, "id"), content);
        else saveMemory(sql, rememberKnowledge(lease.event.agentId, content, .7));
      }
      this.shareFacts(sql, lease, context, reply);
    });
  }

  private shareFacts(sql: SqlStorage, lease: ConversationLease, context: ConversationContext, reply: RuntimeReply) {
    const { agentId, at, id: turnId } = lease.event;
    for (const id of reply.usedFactIds) {
      const recalled = context.memories.find(memory => memory.id === id);
      if (recalled) { reinforceSharedMemory(sql, agentId, id, turnId, at); continue; }
      const activity = context.activities.find(item => item.id === id);
      if (!activity) continue;
      const existing = sql.exec<Row>(`SELECT m.id FROM memories m WHERE agent_id=? AND type='experience'
        AND (expires_at IS NULL OR expires_at>?) AND EXISTS(SELECT 1 FROM json_each(m.content_json,'$.sourceIds') WHERE value=?)
        ORDER BY importance DESC,created_at DESC,id LIMIT 1`, agentId, at, id).toArray()[0];
      if (existing) {
        reinforceSharedMemory(sql, agentId, text(existing, "id"), turnId, at);
        continue;
      }
      // A real shared Activity can become a self-contained memory even if its
      // initial experience was not retained. No old sensory reward is replayed.
      const memory: RuntimeMemory = {
        id: stableId([agentId, "memory", "shared", id]), agentId, importance: .25, occurredAt: activity.at,
        createdAt: at, updatedAt: at, expiresAt: worldTime(at + 7 * daySeconds),
        content: { type: "experience", occurredAt: activity.at, summary: activity.text,
          sourceIds: [id, turnId, context.message.id], observedFeatures: [],
          targetLabels: activity.targetLabel ? [activity.targetLabel] : [], subjects: activity.subjectId ? [activity.subjectId] : [],
          observed: activity.fact ? [{ fact: activity.fact, label: activity.subjectId ?? "" }] : [] },
        tags: normalizeTags(["experience", activity.kind, activity.targetLabel ?? "", activity.subjectId ?? ""]),
      };
      saveMemory(sql, memory);
    }
  }

  memories(agentId: string, query: MemoryQuery, at: WorldTime) {
    return searchMemory(this.storage.sql, agentId, query, at);
  }

  eraseSources(agentId: string, sourceIds: readonly string[]) {
    this.storage.transactionSync(() => {
      const sql = this.storage.sql;
      const erased = eraseSourceRecords(sql, agentId, sourceIds);
      // Replies can themselves disclose erased source facts. Follow the saved
      // grounding IDs and retain only the request receipt, without its result.
      for (const id of erased) {
        const replies = sql.exec<Row>(`SELECT id FROM messages WHERE agent_id=? AND direction='outgoing'
          AND (reply_to_id=? OR EXISTS (SELECT 1 FROM json_each(used_fact_ids_json) WHERE value=?))`, agentId, id, id).toArray();
        for (const reply of replies) {
          for (const derived of eraseSourceRecords(sql, agentId, [text(reply, "id")])) erased.add(derived);
        }
        const requests = sql.exec<Row>(`SELECT id FROM pending_events WHERE agent_id=? AND
          (json_extract(payload_json,'$.messageId')=? OR result_message_id=?)`, agentId, id, id).toArray();
        for (const request of requests) {
          for (const derived of eraseSourceRecords(sql, agentId, [text(request, "id")])) erased.add(derived);
        }
        sql.exec(`UPDATE pending_events SET status='failed',stage='terminal',result_json=NULL,result_message_id=NULL,
          lease_until=NULL,expected_commit_id=NULL,processed_at=?,retryable=0,error_code='ERASED'
          WHERE agent_id=? AND (id=? OR json_extract(payload_json,'$.messageId')=? OR result_message_id=?)`,
        Date.now(), agentId, id, id, id);
      }
    });
  }

  activities(limit: number, offset = 0) {
    return this.storage.sql.exec<Row>(`SELECT id,occurred_at,sequence,type,kind,payload_json
      FROM agent_activities ORDER BY occurred_at,sequence LIMIT ? OFFSET ?`, limit, offset).toArray().map(row => ({
      id: text(row, "id"), at: number(row, "occurred_at"), sequence: number(row, "sequence"),
      type: text(row, "type"), kind: text(row, "kind"), payload: json<Record<string, unknown>>(row, "payload_json"),
    }));
  }
}
