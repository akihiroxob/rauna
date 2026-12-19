import type { FactValue, Observation } from "./belief.js";
import type { Goal } from "./cognition-state.js";
import { stableId, type ExperienceEvaluation } from "./experience-learning.js";
import type { Operation } from "./operations.js";
import { daySeconds, worldTime, type WorldTime } from "./time.js";
import { clamp } from "./world-laws.js";

interface MemorySource {
  sourceIds: readonly string[];
}

export interface ExperienceMemory extends MemorySource {
  type: "experience";
  // Null for a time before the recorded world, described only by `period`.
  occurredAt: WorldTime | null;
  period?: string;
  learnedFrom?: string;
  summary: string;
  observedFeatures: readonly string[];
  locationId?: string;
  targetLabels: readonly string[];
  subjects: readonly string[];
  observed: readonly { fact: Observation; label: string }[];
}

export interface KnowledgeMemory extends MemorySource {
  type: "knowledge";
  subject: string;
  predicate: string;
  value: FactValue;
  confidence: number;
  source: "experience" | "education" | "testimony";
  acquiredAt: WorldTime;
  learnedFrom?: string;
}

export interface SkillMemory extends MemorySource {
  type: "skill";
  goal: Goal;
  operations: readonly Operation[];
  preconditions: readonly { subjectId: string; predicate: string; value: FactValue }[];
}

export type MemoryContent = ExperienceMemory | KnowledgeMemory | SkillMemory;
export interface RuntimeMemory {
  id: string;
  agentId: string;
  content: MemoryContent;
  importance: number;
  occurredAt: WorldTime | null;
  createdAt: WorldTime;
  updatedAt: WorldTime;
  expiresAt: WorldTime | null;
  tags: readonly string[];
}

export interface MemoryQuery {
  tags?: readonly string[];
  subject?: string;
  type?: MemoryContent["type"];
  from?: WorldTime;
  to?: WorldTime;
  // Only memories from before the recorded world.
  undated?: boolean;
}

export function normalizeTags(tags: readonly string[]): string[] {
  return [...new Set(tags.map(tag => tag.trim().normalize("NFC").toLowerCase()).filter(Boolean))].sort();
}

export function importanceOf(novelty: number, valence: number, relevance: number, learning: number): number {
  return clamp(.30 * novelty + .30 * Math.abs(valence) + .20 * relevance + .20 * learning);
}

// An experience below the threshold has no row.
export function experienceExpiry(importance: number, at: WorldTime): WorldTime | null | undefined {
  // Round only the threshold comparison to absorb arithmetic noise at .1/.25/.5/.8.
  const level = Math.round(importance * 1e12) / 1e12;
  if (level < .1) return undefined;
  if (level < .25) return worldTime((Math.floor(at / daySeconds) + 1) * daySeconds);
  if (level < .5) return worldTime(at + 7 * daySeconds);
  if (level < .8) return worldTime(at + 30 * daySeconds);
  return null;
}

export function isRemembered(memory: RuntimeMemory, at: WorldTime): boolean {
  return memory.createdAt <= at && (memory.expiresAt === null || memory.expiresAt > at);
}

export function memorySubjects(content: MemoryContent): string[] {
  if (content.type === "knowledge") return [content.subject];
  if (content.type === "experience") return [...content.subjects];
  return [...new Set(content.preconditions.map(fact => fact.subjectId).concat(content.operations.flatMap(op =>
    "targetId" in op ? [op.targetId] : "destinationId" in op ? [op.destinationId] : [])))];
}

export function rankMemories(memories: readonly RuntimeMemory[], agentId: string, query: MemoryQuery, at: WorldTime): RuntimeMemory[] {
  const tags = normalizeTags(query.tags ?? []);
  const matches = (memory: RuntimeMemory) => tags.filter(tag => memory.tags.includes(tag)).length;
  // An undated memory precedes every recorded day.
  const time = (memory: RuntimeMemory) => memory.occurredAt ?? -Infinity;
  const order = (a: RuntimeMemory, b: RuntimeMemory) => b.createdAt - a.createdAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  const candidates = memories.filter(memory => memory.agentId === agentId && isRemembered(memory, at) &&
    (!query.type || memory.content.type === query.type) && (!query.undated || memory.occurredAt === null) &&
    (query.from === undefined || time(memory) >= query.from) && (query.to === undefined || time(memory) < query.to) &&
    (!tags.length && !query.subject || matches(memory) > 0 || !!query.subject && memorySubjects(memory.content).includes(query.subject)));
  // The repository uses this same candidate order before loading at most 100 rows.
  candidates.sort((a, b) => matches(b) - matches(a) || b.importance - a.importance || order(a, b));
  const score = (memory: RuntimeMemory) => .6 * matches(memory) / Math.max(1, tags.length) +
    .25 * memory.importance + .15 * Math.exp(-Math.max(0, at - time(memory)) / (30 * daySeconds));
  return candidates.slice(0, 100).sort((a, b) => score(b) - score(a) || order(a, b)).slice(0, 8);
}

export function rememberExperience(evaluation: ExperienceEvaluation, relevance: number,
  content: ExperienceMemory, tags: readonly string[]): RuntimeMemory | undefined {
  const experience = evaluation.experience;
  const importance = importanceOf(experience.novelty, experience.valence, relevance, evaluation.learning);
  const at = experience.endedAt;
  const expiresAt = experienceExpiry(importance, at);
  if (expiresAt === undefined) return undefined;
  return {
    id: stableId([experience.agentId, "memory", "experience", experience.id]),
    agentId: experience.agentId, content, importance, occurredAt: at, createdAt: at, updatedAt: at, expiresAt,
    tags: normalizeTags(["experience", ...tags, ...content.subjects, ...content.observedFeatures, content.locationId ?? ""]),
  };
}

export function rememberKnowledge(agentId: string, content: KnowledgeMemory, importance: number, basic = false): RuntimeMemory {
  const at = content.acquiredAt;
  return {
    id: stableId([agentId, "memory", "knowledge", content.subject, content.predicate, content.source, content.learnedFrom ?? null, content.value]),
    agentId, content, importance: Math.max(.5, importance), occurredAt: at, createdAt: at, updatedAt: at,
    expiresAt: basic ? null : worldTime(at + 30 * daySeconds),
    tags: normalizeTags(["knowledge", content.source, content.subject, content.predicate, content.learnedFrom ?? "", typeof content.value === "string" ? content.value : ""]),
  };
}

export function rememberSkill(agentId: string, content: SkillMemory, at: WorldTime): RuntimeMemory {
  return {
    id: stableId([agentId, "memory", "skill", content.goal.dimension, content.goal.condition.kind === "fact" ? content.goal.condition : content.goal.condition.key,
      content.operations.map(op => Object.entries(op).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)), content.preconditions]),
    agentId, content, importance: .5, occurredAt: at, createdAt: at, updatedAt: at, expiresAt: worldTime(at + 30 * daySeconds),
    tags: normalizeTags(["skill", content.goal.dimension, ...content.operations.map(op => op.kind), ...memorySubjects(content)]),
  };
}

// A future conversation can call this after it has actually shared the memory.
// The caller persists the unique turn receipt atomically with the new value.
export function strengthenMemory(memory: RuntimeMemory, at: WorldTime): RuntimeMemory {
  if (!isRemembered(memory, at)) return memory;
  const importance = clamp(memory.importance + .05);
  const candidate = experienceExpiry(importance, at);
  const expiresAt = memory.expiresAt === null || candidate === null ? null : worldTime(Math.max(memory.expiresAt, candidate ?? at));
  return { ...memory, importance, updatedAt: at, expiresAt };
}
