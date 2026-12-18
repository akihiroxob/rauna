import { daySeconds, worldTime, type WorldTime } from "./time.js";
import { energyCritical, fatigueCritical } from "./world-laws.js";

export type FactValue = string | number | boolean | null;
export type FactSource = "perception" | "inference" | "testimony" | "memory";

export interface Observation {
  subjectId: string;
  predicate: string;
  value: FactValue;
  observedAt: WorldTime;
  confidence: number;
  source: FactSource;
  locationId?: string;
  sourceRef?: string;
}

export interface BeliefFact extends Observation {
  agentId: string;
}

export interface ObservationInput {
  observation: Observation;
  subjectLabel?: string;
  causeOperationId?: string;
}

export interface PerceptionRecord {
  agentId: string;
  kind: "fact" | "weather" | "body" | "operation_result" | "absence";
  fact: Observation;
  subjectLabel: string;
  causeOperationId?: string;
  // Conflicting testimony is retained as evidence even if it does not replace Belief.
  accepted: boolean;
}

export interface BeliefState {
  agentId: string;
  facts: readonly BeliefFact[];
  activities: readonly PerceptionRecord[];
}

const key = ({ subjectId, predicate }: Observation) => JSON.stringify([subjectId, predicate]);
const observationFields = new Set([
  "subjectId", "predicate", "value", "observedAt", "confidence", "source", "locationId", "sourceRef",
]);

export function validateObservation(fact: Observation) {
  worldTime(fact.observedAt);
  if (Object.keys(fact).some(field => !observationFields.has(field)) ||
      typeof fact.subjectId !== "string" || !fact.subjectId || typeof fact.predicate !== "string" || !fact.predicate ||
      !["perception", "inference", "testimony", "memory"].includes(fact.source) ||
      !Number.isFinite(fact.confidence) || fact.confidence < 0 || fact.confidence > 1 ||
      (fact.locationId !== undefined && (typeof fact.locationId !== "string" || !fact.locationId || fact.locationId.includes(":"))) ||
      (fact.sourceRef !== undefined && (typeof fact.sourceRef !== "string" || !fact.sourceRef))) {
    throw new Error("Invalid observation");
  }
  const { value, predicate } = fact;
  if ((value !== null && !["string", "number", "boolean"].includes(typeof value)) ||
      (typeof value === "number" && !Number.isFinite(value))) throw new Error("Invalid fact value");
  if (predicate === "location" && value !== null &&
      (typeof value !== "string" || !/^(space|on|inside|heldBy):[^:]+$/.test(value))) {
    throw new Error("Invalid location fact");
  }
  if (predicate.startsWith("body.") || predicate === "environment.wetness") {
    if (typeof value !== "number" || value < 0 || value > 1) throw new Error("Invalid normalized sensation");
  }
}

export function openBelief(agentId: string, initial: readonly Observation[] = []): BeliefState {
  const facts = new Map<string, BeliefFact>();
  for (const observation of initial) {
    validateObservation(observation);
    facts.set(key(observation), { ...observation, agentId });
  }
  return { agentId, facts: [...facts.values()], activities: [] };
}

function direct(fact: Observation): boolean {
  return fact.source === "perception" && fact.confidence >= 0.95;
}

function accept(observation: Observation, previous: BeliefFact | undefined): boolean {
  if (!previous) return true;
  if (observation.observedAt < previous.observedAt) return false;
  // Indirect reports also must not make an old direct observation appear fresh.
  if (direct(previous) && !direct(observation)) return false;
  return true;
}

function crossedSafety(predicate: string, before: number, after: number): boolean {
  if (predicate === "body.energy") return energyCritical(before) !== energyCritical(after);
  if (predicate === "body.fatigue") return fatigueCritical(before) !== fatigueCritical(after);
  return false;
}

function significant(previous: Observation | undefined, current: Observation): boolean {
  if (!previous) return true;
  if (Math.floor(previous.observedAt / daySeconds) !== Math.floor(current.observedAt / daySeconds)) return true;
  if (previous.source !== current.source || previous.sourceRef !== current.sourceRef) return true;
  if (typeof previous.value === "number" && typeof current.value === "number" &&
      (current.predicate.startsWith("body.") ||
        current.predicate === "environment.temperature" || current.predicate === "environment.wetness")) {
    return Math.abs(previous.value - current.value) >= 0.1 - 1e-9 ||
      crossedSafety(current.predicate, previous.value, current.value);
  }
  return previous.value !== current.value;
}

function recordKind(input: ObservationInput): PerceptionRecord["kind"] {
  if (input.causeOperationId) return "operation_result";
  if (input.observation.predicate === "location" && input.observation.value === null) return "absence";
  if (input.observation.predicate.startsWith("body.")) return "body";
  if (input.observation.predicate === "environment.weather") return "weather";
  return "fact";
}

export function updateBelief(state: BeliefState, observations: readonly ObservationInput[]): BeliefState {
  // Build indexes once for this batch. Always compare against the last recorded
  // sensation so several small changes can eventually produce a history entry.
  const facts = new Map(state.facts.map(fact => [key(fact), fact]));
  const lastRecorded = new Map<string, PerceptionRecord>();
  const linked = new Set<string>();
  for (const activity of state.activities) {
    lastRecorded.set(JSON.stringify([key(activity.fact), activity.accepted]), activity);
    if (activity.causeOperationId) linked.add(JSON.stringify([activity.causeOperationId, key(activity.fact)]));
  }
  const records: PerceptionRecord[] = [];
  for (const input of observations) {
    const observation = { ...input.observation };
    validateObservation(observation);
    const factKey = key(observation);
    const previous = facts.get(factKey);
    const accepted = accept(observation, previous);
    if (accepted) facts.set(factKey, { ...observation, agentId: state.agentId });
    // An indirect report that agrees with direct evidence doesn't need a conflict record.
    if (!accepted && previous?.value === observation.value) continue;
    const recordedKey = JSON.stringify([factKey, accepted]);
    const recorded = lastRecorded.get(recordedKey);
    const linkedKey = input.causeOperationId && JSON.stringify([input.causeOperationId, factKey]);
    const forced = linkedKey && !linked.has(linkedKey);
    if (!forced && !significant(recorded?.fact, observation)) continue;
    const label = facts.get(JSON.stringify([observation.subjectId, "label"]))?.value;
    const record: PerceptionRecord = {
      agentId: state.agentId,
      kind: recordKind(input),
      fact: observation,
      subjectLabel: input.subjectLabel ?? (typeof label === "string" ? label : observation.subjectId),
      ...(input.causeOperationId ? { causeOperationId: input.causeOperationId } : {}),
      accepted,
    };
    records.push(record);
    lastRecorded.set(recordedKey, record);
    if (linkedKey) linked.add(linkedKey);
  }
  return { ...state, facts: [...facts.values()], activities: records.length ? [...state.activities, ...records] : state.activities };
}

export function isLastKnown(fact: BeliefFact, at: WorldTime): boolean {
  const changing = fact.predicate === "location" || fact.predicate === "existence" ||
    fact.predicate === "container.isOpen" || fact.predicate.startsWith("environment.") || fact.predicate.startsWith("body.");
  return changing && (fact.source === "memory" || at - fact.observedAt > 6 * 3600);
}
