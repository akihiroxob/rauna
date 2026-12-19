import { rebuildLatestPerceptions } from "./runtime-perception-storage.js";
import { openMemory, type Highlight, type SkillTrace } from "../application/runtime-memory.js";
import { isRemembered, memorySubjects, normalizeTags, rankMemories, rememberKnowledge, strengthenMemory, type KnowledgeMemory, type MemoryContent, type MemoryQuery, type RuntimeMemory } from "../domain/runtime-memory.js";
import { daySeconds, worldTime, type WorldTime } from "../domain/time.js";
import { json, number, text, type Row } from "./runtime-sqlite-rows.js";

function decodeMemory(sql: SqlStorage, row: Row): RuntimeMemory {
  const id = text(row, "id");
  const content = json<MemoryContent>(row, "content_json");
  if (number(row, "schema_version") !== 1 || content.type !== row.type || !content.sourceIds.length) throw new Error("Invalid memory content");
  return {
    id, agentId: text(row, "agent_id"), content, importance: number(row, "importance"),
    occurredAt: row.occurred_at === null ? null : worldTime(number(row, "occurred_at")),
    createdAt: worldTime(number(row, "created_at")), updatedAt: worldTime(number(row, "updated_at")),
    expiresAt: row.expires_at === null ? null : worldTime(number(row, "expires_at")),
    tags: sql.exec<Row>("SELECT tag FROM memory_tags WHERE memory_id=? ORDER BY tag", id).toArray().map(row => text(row, "tag")),
  };
}

export function loadMemory(sql: SqlStorage, agentId: string, at: WorldTime, runtime: Row) {
  const state = openMemory();
  const skills = sql.exec<Row>("SELECT * FROM memories WHERE agent_id=? AND type='skill' AND (expires_at IS NULL OR expires_at>?)", agentId, at)
    .toArray().map(row => decodeMemory(sql, row));
  return { ...state, skills: Object.fromEntries(skills.map(item => [item.id, item])),
    highlights: json<Highlight[]>(runtime, "memory_highlights_json"),
    trace: json<SkillTrace | null>(runtime, "memory_trace_json"),
  };
}

export function saveMemory(sql: SqlStorage, memory: RuntimeMemory, explicitUpdate = false) {
  if (!explicitUpdate && memory.content.type === "knowledge") {
    const content = memory.content;
    const sameClaim = sql.exec<Row>(`SELECT 1 FROM memories m JOIN memory_subjects s ON s.memory_id=m.id
      WHERE m.agent_id=? AND m.type='knowledge' AND s.subject_id=?
      AND json_extract(m.content_json,'$.predicate')=? AND json_extract(m.content_json,'$.source')=?
      AND json_extract(m.content_json,'$.learnedFrom') IS ?
      AND json_extract(m.content_json,'$.value') IS json_extract(?,'$.value')
      AND json_type(m.content_json,'$.value')=json_type(?,'$.value')
      AND (m.expires_at IS NULL OR m.expires_at>?) LIMIT 1`,
    memory.agentId, content.subject, content.predicate, content.source, content.learnedFrom ?? null,
    JSON.stringify(content), JSON.stringify(content), memory.createdAt).toArray();
    if (sameClaim.length) return;
  }
  const existing = sql.exec<Row>("SELECT * FROM memories WHERE id=?", memory.id).toArray()[0];
  if (existing) {
    if (existing.agent_id !== memory.agentId || existing.type !== memory.content.type) throw new Error("Memory ID collision");
    // Ordinary observations do not refresh an already remembered fact.
    if (!explicitUpdate && memory.content.type !== "skill" && (existing.expires_at === null || number(existing, "expires_at") > memory.createdAt)) return;
  }
  sql.exec(`INSERT INTO memories (id,agent_id,type,content_json,schema_version,importance,occurred_at,created_at,updated_at,expires_at)
    VALUES (?,?,?,?,1,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET content_json=excluded.content_json,importance=excluded.importance,
    occurred_at=excluded.occurred_at,created_at=excluded.created_at,updated_at=excluded.updated_at,expires_at=excluded.expires_at`,
  memory.id, memory.agentId, memory.content.type, JSON.stringify(memory.content), memory.importance,
  memory.occurredAt, memory.createdAt, memory.updatedAt, memory.expiresAt);
  sql.exec("DELETE FROM memory_tags WHERE memory_id=?", memory.id);
  for (const tag of memory.tags) sql.exec("INSERT INTO memory_tags VALUES (?,?)", memory.id, tag);
  sql.exec("DELETE FROM memory_subjects WHERE memory_id=?", memory.id);
  for (const subject of new Set(memorySubjects(memory.content))) sql.exec("INSERT INTO memory_subjects VALUES (?,?)", memory.id, subject);
}

export function searchMemory(sql: SqlStorage, agentId: string, query: MemoryQuery, at: WorldTime, counterpart?: string): RuntimeMemory[] {
  const tags = normalizeTags(query.tags ?? []);
  const tagList = tags.map(() => "?").join(",");
  const matchCount = tags.length ? `(SELECT count(*) FROM memory_tags t WHERE t.memory_id=m.id AND t.tag IN (${tagList}))` : "0";
  const filters = ["m.agent_id=?", "m.created_at<=?", "(m.expires_at IS NULL OR m.expires_at>?)"];
  const args: SqlStorageValue[] = [agentId, at, at];
  if (counterpart) {
    filters.push("NOT EXISTS(SELECT 1 FROM memory_subjects s WHERE s.memory_id=m.id AND substr(s.subject_id,1,7)='person:' AND s.subject_id<>?)");
    args.push(`person:${counterpart}`);
  }
  if (query.type) { filters.push("m.type=?"); args.push(query.type); }
  if (query.from !== undefined) { filters.push("m.occurred_at>=?"); args.push(query.from); }
  if (query.to !== undefined) { filters.push("(m.occurred_at IS NULL OR m.occurred_at<?)"); args.push(query.to); }
  if (query.undated) filters.push("m.occurred_at IS NULL");
  const matches: string[] = [];
  if (tags.length) { matches.push(`${matchCount}>0`); args.push(...tags); }
  if (query.subject) {
    matches.push("EXISTS(SELECT 1 FROM memory_subjects s WHERE s.memory_id=m.id AND s.subject_id=?)");
    args.push(query.subject);
  }
  if (matches.length) filters.push(`(${matches.join(" OR ")})`);
  const rows = sql.exec<Row>(`SELECT m.*, ${matchCount} AS matched_tags FROM memories m WHERE ${filters.join(" AND ")}
    ORDER BY matched_tags DESC,m.importance DESC,m.created_at DESC,m.id LIMIT 100`, ...tags, ...args).toArray();
  const memories = rows.map(row => decodeMemory(sql, row));
  // The speaker chooses among all of the bounded early memories.
  return query.undated ? memories : rankMemories(memories, agentId, query, at);
}

// Only use after a real sharing event is accepted. Mere recall has no effect.
export function reinforceSharedMemory(sql: SqlStorage, agentId: string, id: string, turnId: string, at: WorldTime) {
  const row = sql.exec<Row>("SELECT * FROM memories WHERE id=? AND agent_id=?", id, agentId).toArray()[0];
  if (!row) return undefined;
  const memory = decodeMemory(sql, row);
  // Early memories never fade. Linking a turn to them would let erasing that
  // conversation erase the memory as well.
  if (memory.occurredAt === null || !isRemembered(memory, at) || sql.exec<Row>("SELECT 1 FROM memory_reinforcements WHERE memory_id=? AND turn_id=?", id, turnId).toArray().length) return memory;
  const updated = strengthenMemory(memory, at);
  sql.exec("INSERT INTO memory_reinforcements VALUES (?,?)", id, turnId);
  const content = { ...updated.content, sourceIds: [...new Set([...updated.content.sourceIds, turnId])] };
  const saved = { ...updated, content };
  saveMemory(sql, saved, true);
  return saved;
}

// Contradictory reports get separate IDs. A verified explicit correction
// from the same source can replace its own previous report and its tags.
export function correctKnowledge(sql: SqlStorage, agentId: string, id: string, correction: KnowledgeMemory) {
  const row = sql.exec<Row>("SELECT * FROM memories WHERE id=? AND agent_id=? AND type='knowledge'", id, agentId).toArray()[0];
  if (!row) throw new Error("Knowledge to correct was not found");
  const memory = decodeMemory(sql, row);
  const previous = memory.content;
  if (previous.type !== "knowledge" || previous.subject !== correction.subject || previous.predicate !== correction.predicate ||
      previous.source !== correction.source || previous.learnedFrom !== correction.learnedFrom ||
      correction.acquiredAt < memory.updatedAt) throw new Error("Knowledge correction must come from the original source");
  const updated = rememberKnowledge(agentId, {
    ...correction, sourceIds: [...new Set([...previous.sourceIds, ...correction.sourceIds])],
  }, memory.importance, memory.expiresAt === null);
  saveMemory(sql, { ...updated, id, createdAt: memory.createdAt }, true);
}

// At a world-day boundary, remove expired records. Source IDs are deliberately
// weak references, so still-valid memories survive ordinary log expiration.
export function expireHistory(sql: SqlStorage, agentId: string, boundary: WorldTime) {
  sql.exec("DELETE FROM memories WHERE agent_id=? AND expires_at<=?", agentId, boundary);
  sql.exec("DELETE FROM agent_state_history WHERE agent_id=? AND occurred_at<=?", agentId, boundary - 90 * daySeconds);
  sql.exec("DELETE FROM agent_activities WHERE agent_id=? AND type<>'summary' AND occurred_at<=?", agentId, boundary - 90 * daySeconds);
  sql.exec("DELETE FROM agent_latest_perceptions WHERE agent_id=? AND occurred_at<=?", agentId, boundary - 90 * daySeconds);
  sql.exec("DELETE FROM agent_activities WHERE agent_id=? AND type='summary' AND occurred_at<=?", agentId, boundary - 365 * daySeconds);
  sql.exec("DELETE FROM messages WHERE agent_id=? AND occurred_at<=?", agentId, boundary - 30 * daySeconds);
}

// The caller must identify the source records for an authorized erasure.
// This also works when the original source has already expired.
export function eraseSourceRecords(sql: SqlStorage, agentId: string, sourceIds: readonly string[]) {
  const erased = new Set(sourceIds);
  const actions = sql.exec<Row>("SELECT id,cause_activity_id,payload_json FROM agent_activities WHERE agent_id=?", agentId).toArray();
  // Follow causal references, including the links retained in Experience.
  let changed = true;
  while (changed) {
    changed = false;
    for (const row of actions) {
      const id = text(row, "id");
      if (erased.has(id)) continue;
      const payload = json<{ experience?: { causeActivityIds: string[] } }>(row, "payload_json");
      if (typeof row.cause_activity_id === "string" && erased.has(row.cause_activity_id) ||
          payload.experience?.causeActivityIds.some(source => erased.has(source))) {
        erased.add(id);
        changed = true;
      }
    }
  }
  for (const row of actions) {
    const id = text(row, "id");
    const payload = json<{ type: string; facts?: Highlight[] }>(row, "payload_json");
    if (payload.type !== "summary" || !payload.facts) continue;
    const facts = payload.facts.filter(item => !erased.has(item.sourceId) && !item.sourceIds?.some(source => erased.has(source)));
    if (facts.length !== payload.facts.length) {
      sql.exec("UPDATE agent_activities SET payload_json=? WHERE id=? AND agent_id=?", JSON.stringify({ ...payload, facts }), id, agentId);
    }
  }
  for (const row of sql.exec<Row>("SELECT id,content_json FROM memories WHERE agent_id=?", agentId).toArray()) {
    const content = json<MemoryContent>(row, "content_json");
    if (content.sourceIds.some(source => erased.has(source))) {
      erased.add(text(row, "id"));
      sql.exec("DELETE FROM memories WHERE id=? AND agent_id=?", row.id, agentId);
    }
  }
  // Remove references still held for the current daily summary and unfinished skill.
  for (const row of sql.exec<Row>("SELECT r.* FROM runtime_state r JOIN agents a ON a.world_id=r.world_id WHERE a.agent_id=?", agentId).toArray()) {
    const highlights = json<Highlight[]>(row, "memory_highlights_json").filter(item =>
      !erased.has(item.sourceId) && !item.sourceIds.some(id => erased.has(id)));
    const trace = json<SkillTrace | null>(row, "memory_trace_json");
    sql.exec("UPDATE runtime_state SET memory_highlights_json=?,memory_trace_json=? WHERE world_id=?",
      JSON.stringify(highlights), JSON.stringify(trace?.sourceIds.some(id => erased.has(id)) ? null : trace), row.world_id);
  }
  for (const id of erased) {
    sql.exec("DELETE FROM agent_state_history WHERE agent_id=? AND activity_id=?", agentId, id);
    sql.exec("DELETE FROM agent_belief_states WHERE agent_id=? AND source_ref=?", agentId, id);
    sql.exec("DELETE FROM agent_activities WHERE agent_id=? AND id=?", agentId, id);
    sql.exec("DELETE FROM messages WHERE agent_id=? AND id=?", agentId, id);
  }
  rebuildLatestPerceptions(sql, agentId);
  return erased;
}
