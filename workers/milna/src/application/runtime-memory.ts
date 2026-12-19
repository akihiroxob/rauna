import type { ExperienceEvaluation, ObservedEvidence } from "../domain/experience-learning.js";
import { stableId } from "../domain/experience-learning.js";
import type { Intention } from "../domain/intention.js";
import type { OperationEvent } from "../domain/operation-execution.js";
import { importanceOf, isRemembered, rankMemories, rememberExperience, rememberKnowledge, rememberSkill,
  type ExperienceMemory, type RuntimeMemory, type SkillMemory } from "../domain/runtime-memory.js";
import { daySeconds, worldTime, type WorldTime } from "../domain/time.js";
import type { RuntimeActivity, RuntimeState } from "./simulation-runtime.js";

export interface Highlight {
  key: string;
  sourceId: string;
  occurredAt: WorldTime;
  text: string;
  importance: number;
  sourceIds: readonly string[];
}

export interface SkillTrace {
  intentionId: string;
  preconditions: SkillMemory["preconditions"];
  sourceIds: readonly string[];
}

export interface RuntimeMemoryState {
  pending: Readonly<Record<string, RuntimeMemory>>;
  skills: Readonly<Record<string, RuntimeMemory>>;
  highlights: readonly Highlight[];
  trace: SkillTrace | null;
}

export function openMemory(): RuntimeMemoryState {
  return { pending: {}, skills: {}, highlights: [], trace: null };
}

function store(state: RuntimeMemoryState, memory: RuntimeMemory): RuntimeMemoryState {
  const existing = state.pending[memory.id] ?? state.skills[memory.id];
  if (existing && isRemembered(existing, memory.createdAt) && memory.content.type !== "skill") return state;
  // A successful repeat of a skill extends its use, preserving its original identity.
  const updated = existing && isRemembered(existing, memory.createdAt) ? {
    ...memory, createdAt: existing.createdAt, importance: Math.max(existing.importance, memory.importance),
  } : memory;
  return { ...state, pending: { ...state.pending, [updated.id]: updated },
    skills: updated.content.type === "skill" ? { ...state.skills, [updated.id]: updated } : state.skills };
}

function highlight(state: RuntimeMemoryState, entry: Highlight): RuntimeMemoryState {
  const order = (a: Highlight, b: Highlight) => b.importance - a.importance ||
    a.occurredAt - b.occurredAt || (a.sourceId < b.sourceId ? -1 : a.sourceId > b.sourceId ? 1 : 0);
  const previous = state.highlights.find(item => item.key === entry.key);
  if (previous && order(previous, entry) <= 0) return state;
  return { ...state, highlights: [...state.highlights.filter(item => item.key !== entry.key), entry].sort(order).slice(0, 10) };
}

const actionLabels: Record<string, string> = {
  move: "移動", grasp: "手に取る", place: "置く", consume: "摂取", observe: "観察", read: "読む", rest: "休息", wait: "待機", routine: "日課",
};

// Every fact and label in a memory comes from the actual Activity at this
// boundary. Keeping this snapshot makes it meaningful after raw log expiry.
export function encodeExperience(state: RuntimeState, evaluation: ExperienceEvaluation,
  perceptions: readonly ObservedEvidence[], event?: OperationEvent, action?: RuntimeActivity): RuntimeState {
  const experience = evaluation.experience;
  const observed = perceptions.filter(item => item.record.accepted).map(({ record }) => ({ fact: record.fact, label: record.subjectLabel }));
  const locationId = typeof action?.payload.locationId === "string" ? action.payload.locationId : observed[0]?.fact.locationId;
  const target = typeof action?.payload.targetLabel === "string" ? action.payload.targetLabel : undefined;
  const labels = [...new Set([...(target ? [target] : []), ...observed.map(item => item.label)])];
  const subjects = [...new Set([...observed.map(item => item.fact.subjectId),
    ...(event && "targetId" in event.operation ? [event.operation.targetId] : []),
    ...(event && "destinationId" in event.operation ? [event.operation.destinationId] : [])])].sort();
  const description = observed.filter(item => !item.fact.predicate.startsWith("body.")).map(item =>
    `${item.label}の${item.fact.predicate}=${JSON.stringify(item.fact.value)}`).join("、");
  const summary = event
    ? `${target ?? locationId ?? ""} ${actionLabels[event.operation.kind]}（${event.status === "completed" ? "完了" : "失敗"}）${description ? `。 ${description}` : ""}`.trim()
    : description || `${observed[0]?.label ?? ""} ${experience.summary}`.trim();
  const sourceIds = [experience.id, ...experience.causeActivityIds];
  const content: ExperienceMemory = {
    type: "experience", occurredAt: experience.endedAt, summary, sourceIds, observed,
    observedFeatures: experience.featureRewards.map(reward => reward.key), targetLabels: labels, subjects,
    ...(locationId ? { locationId } : {}),
  };
  // Operations on the currently selected goal receive direct relevance.
  // An idle wait is not a significant daily event simply because time elapsed.
  const relevance = event && event.operation.kind !== "wait" && state.intention?.goal ? 1 :
    event?.operation.kind === "wait" ? 0 : .5;
  let memory = state.memory;
  const record = rememberExperience(evaluation, relevance, content, [
    event?.operation.kind ?? "observation", ...observed.map(item => item.fact.predicate), ...labels,
  ]);
  if (record) {
    memory = store(memory, record);
    const key = event ? `action:${event.operation.kind}:${target ?? locationId ?? ""}` :
      `observation:${observed[0]?.fact.subjectId}:${observed[0]?.fact.predicate}`;
    memory = highlight(memory, { key, sourceId: experience.id, occurredAt: experience.endedAt,
      text: summary, importance: record.importance, sourceIds });
  }
  if (event?.status === "completed" && event.operation.kind === "read") {
    for (const { record } of perceptions) {
      const fact = record.fact;
      if (!fact.sourceRef || fact.predicate === "information.read") continue;
      // A textbook claim remains sourced even when conflicting with direct
      // perception and rejected as the agent's current belief.
      const knowledge = rememberKnowledge(state.belief.agentId, {
        type: "knowledge", subject: fact.subjectId, predicate: fact.predicate, value: fact.value,
        confidence: fact.confidence, source: "education", acquiredAt: fact.observedAt,
        learnedFrom: fact.sourceRef, sourceIds,
      }, importanceOf(experience.novelty, experience.valence, 1, 1),
      event.fact?.kind === "read" && event.fact.claims.some(claim => claim.basic === true &&
        claim.subjectId === fact.subjectId && claim.predicate === fact.predicate && claim.value === fact.value));
      memory = store(memory, knowledge);
    }
  }
  // Stable properties actually discovered through the senses are useful
  // knowledge too. Changing locations, bodily states and weather remain in
  // Belief and the experiential record.
  for (const { record, novel } of perceptions) {
    const fact = record.fact;
    const useful = fact.predicate === "kind" || fact.predicate === "nutrition.taste" ||
      fact.predicate.startsWith("physical.") || fact.predicate.startsWith("appearance.");
    if (!novel || !record.accepted || !useful || fact.value === null || fact.source !== "perception" ||
        fact.confidence < .95 || fact.sourceRef) continue;
    memory = store(memory, rememberKnowledge(state.belief.agentId, {
      type: "knowledge", subject: fact.subjectId, predicate: fact.predicate, value: fact.value,
      confidence: fact.confidence, source: "experience", acquiredAt: fact.observedAt, sourceIds,
    }, importanceOf(1, experience.valence, relevance, 1)));
  }
  if (event?.status === "completed" && memory.trace?.intentionId === state.intention?.id && memory.trace) {
    memory = { ...memory, trace: { ...memory.trace, sourceIds: [...memory.trace.sourceIds, ...sourceIds] } };
  }
  return { ...state, memory };
}

export function startSkillTrace(state: RuntimeState, intention: Intention): RuntimeState {
  const subjects = new Set([state.belief.agentId, ...intention.plan.flatMap(op =>
    [...("targetId" in op ? [op.targetId] : []), ...("destinationId" in op ? [op.destinationId] : [])])]);
  const preconditions = state.belief.facts.filter(fact => subjects.has(fact.subjectId) &&
    ["location", "existence", "container.isOpen", "nutrition.edible"].includes(fact.predicate))
    .map(({ subjectId, predicate, value }) => ({ subjectId, predicate, value }))
    .sort((a, b) => a.subjectId < b.subjectId ? -1 : a.subjectId > b.subjectId ? 1 : a.predicate < b.predicate ? -1 : a.predicate > b.predicate ? 1 : 0);
  return { ...state, memory: { ...state.memory, trace: intention.goal ? { intentionId: intention.id, preconditions, sourceIds: [] } : null } };
}

export function finishSkillTrace(state: RuntimeState, achieved: boolean): RuntimeState {
  const { intention, memory } = state;
  const trace = memory.trace;
  if (!trace || !intention || trace.intentionId !== intention.id || intention.status === "running") return state;
  let updated = { ...memory, trace: null } as RuntimeMemoryState;
  if (achieved && intention.status === "completed" && intention.goal && trace.sourceIds.length) {
    updated = store(updated, rememberSkill(state.belief.agentId, {
      type: "skill", goal: intention.goal, operations: intention.plan, preconditions: trace.preconditions, sourceIds: trace.sourceIds,
    }, state.execution.at));
  }
  return { ...state, memory: updated };
}

export function recalledSkills(state: RuntimeState): SkillMemory[] {
  return rankMemories(Object.values(state.memory.skills), state.belief.agentId, { type: "skill" }, state.execution.at)
    .flatMap(memory => memory.content.type === "skill" ? [memory.content] : []);
}

export function closeMemoryDay(state: RuntimeState): RuntimeState {
  const at = state.execution.at;
  const from = worldTime(at - daySeconds);
  const facts = state.memory.highlights.filter(item => item.occurredAt >= from && item.occurredAt < at)
    .sort((a, b) => a.occurredAt - b.occurredAt || (a.sourceId < b.sourceId ? -1 : a.sourceId > b.sourceId ? 1 : 0));
  const summary: RuntimeActivity = {
    id: stableId([state.belief.agentId, "summary", from]), at, type: "summary", kind: "day",
    payload: { type: "summary", kind: "day", from, to: at, facts: facts.map(({ sourceId, occurredAt, text, sourceIds }) => ({ sourceId, occurredAt, text, sourceIds })) },
  };
  return { ...state, activities: [...state.activities, summary],
    memory: { ...state.memory, highlights: [], skills: Object.fromEntries(Object.entries(state.memory.skills).filter(([, item]) => isRemembered(item, at))) } };
}
