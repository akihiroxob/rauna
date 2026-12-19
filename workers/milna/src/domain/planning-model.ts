import type { FactValue } from "./belief.js";
import {
  decayCognition, fulfillment, type Commitment, type Emotion, type Metrics, type Personality,
  type Satisfaction, type SelfAbilities,
} from "./cognition-state.js";
import type { Body } from "./local-world.js";
import type { SkillMemory } from "./runtime-memory.js";
import type { Operation } from "./operations.js";
import type { KnownConnection, SubjectiveState } from "./subjective-state.js";
import { advanceBody, clamp } from "./world-laws.js";

export interface CognitionInput {
  subjective: SubjectiveState;
  personality: Personality;
  emotions: Emotion;
  satisfaction: Satisfaction;
  abilities: SelfAbilities;
  commitments: readonly Commitment[];
  skills?: readonly SkillMemory[];
}

interface Evidence {
  value: FactValue;
  confidence: number;
  fresh: boolean;
}

export interface PredictedState {
  facts: Readonly<Record<string, Readonly<Record<string, Evidence>>>>;
  body: Body;
  emotions: Emotion;
  satisfaction: Satisfaction;
  seconds: number;
  confidence: number;
  explored: readonly string[];
}

export function initialPrediction(input: CognitionInput): PredictedState | undefined {
  const { energy, fatigue, hydration, health } = input.subjective.ownBody;
  if (energy === undefined || fatigue === undefined || hydration === undefined || health === undefined ||
      ![energy, fatigue, hydration, health].every(value => Number.isFinite(value) && value >= 0 && value <= 1)) return undefined;
  const subjects = new Map<string, Map<string, Evidence>>();
  for (const fact of input.subjective.facts) {
    let fields = subjects.get(fact.subjectId);
    if (!fields) {
      fields = new Map();
      subjects.set(fact.subjectId, fields);
    }
    const fresh = fact.freshness === "current";
    fields.set(fact.predicate, { value: fact.value, confidence: fresh ? fact.confidence : Math.min(0.5, fact.confidence), fresh });
  }
  return {
    facts: Object.fromEntries([...subjects].map(([id, fields]) => [id, Object.fromEntries(fields)])),
    body: { energy, fatigue, hydration, health },
    emotions: { ...input.emotions }, satisfaction: { ...input.satisfaction },
    seconds: 0, confidence: 1, explored: [],
  };
}

export function evidence(input: CognitionInput, state: PredictedState, id: string, predicate: string): Evidence | undefined {
  const fact = state.facts[id]?.[predicate];
  if (fact !== undefined) return fact;
  const kind = state.facts[id]?.kind;
  const known = kind && input.subjective.knownKinds.find(candidate => candidate.kind === kind.value);
  const estimate = known?.expectations.find(candidate => candidate.predicate === predicate);
  if (!known || !estimate) return undefined;
  // A kind-level expectation is an inference, not a measurement of this item.
  return { value: estimate.value, confidence: Math.min(kind!.confidence, known.confidence) * 0.8, fresh: false };
}

type NumberEvidence = Evidence & { value: number };

function numeric(input: CognitionInput, state: PredictedState, id: string, predicate: string): NumberEvidence | undefined {
  const fact = evidence(input, state, id, predicate);
  return typeof fact?.value === "number" && Number.isFinite(fact.value) ? fact as NumberEvidence : undefined;
}

function setFact(state: PredictedState, id: string, predicate: string, value: FactValue, confidence: number): PredictedState {
  return { ...state, facts: {
    ...state.facts, [id]: { ...state.facts[id], [predicate]: { value, confidence, fresh: true } },
  } };
}

type LocationPath = { room: string; confidence: number; parents: string[]; inside: string[] };
// Predicted fact maps are immutable. Many metrics and candidate operations
// inspect the same positions while only the predicted body or time changes.
const locationPaths = new WeakMap<PredictedState["facts"], Map<string, LocationPath | undefined>>();

function locationPath(state: PredictedState, id: string): LocationPath | undefined {
  let cached = locationPaths.get(state.facts);
  if (!cached) {
    cached = new Map();
    locationPaths.set(state.facts, cached);
  }
  if (!cached.has(id)) cached.set(id, traceLocation(state, id));
  return cached.get(id);
}

function traceLocation(state: PredictedState, id: string): LocationPath | undefined {
  const seen = new Set<string>();
  const parents: string[] = [];
  const inside: string[] = [];
  let confidence = 1;
  while (!seen.has(id)) {
    seen.add(id);
    if (state.facts[id]?.existence?.value === false) return undefined;
    const location = state.facts[id]?.location;
    if (typeof location?.value !== "string") return undefined;
    const [predicate, parent] = location.value.split(":");
    if (!parent) return undefined;
    confidence = Math.min(confidence, location.confidence);
    if (predicate === "space") return { room: parent, confidence, parents, inside };
    if (predicate === "inside") inside.push(parent);
    parents.push(parent);
    id = parent;
  }
  return undefined;
}

export function roomOf(state: PredictedState, id: string): string | undefined {
  return locationPath(state, id)?.room;
}

function visible(input: CognitionInput, state: PredictedState, id: string): number | undefined {
  const actor = locationPath(state, input.subjective.agentId);
  const target = locationPath(state, id);
  if (!actor || !target || actor.room !== target.room) return undefined;
  let confidence = Math.min(actor.confidence, target.confidence);
  for (const container of target.inside) {
    const open = evidence(input, state, container, "container.isOpen");
    if (open?.value !== true) return undefined;
    confidence = Math.min(confidence, open.confidence);
  }
  return confidence;
}

function children(state: PredictedState, parentId: string, predicates: readonly string[]): string[] {
  return Object.keys(state.facts).filter(id => {
    const location = state.facts[id].location?.value;
    return predicates.some(predicate => location === `${predicate}:${parentId}`) &&
      state.facts[id].existence?.value !== false;
  });
}

function mass(input: CognitionInput, state: PredictedState, id: string, seen = new Set<string>()): NumberEvidence | undefined {
  if (seen.has(id)) return undefined;
  seen.add(id);
  const own = numeric(input, state, id, "physical.massG");
  if (!own || own.value < 0) return undefined;
  // Closed containers may hide contents whose weight we do not know.
  if (evidence(input, state, id, "container.isOpen")?.value === false) return undefined;
  let value = own.value;
  let confidence = own.confidence;
  for (const child of children(state, id, ["inside", "on", "heldBy"])) {
    const part = mass(input, state, child, seen);
    if (!part) return undefined;
    value += part.value;
    confidence = Math.min(confidence, part.confidence);
  }
  return { value, confidence, fresh: own.fresh };
}

function load(
  input: CognitionInput, state: PredictedState, ids: readonly string[], measure: "mass" | "volume",
): NumberEvidence | undefined {
  let value = 0;
  let confidence = 1;
  for (const id of ids) {
    const item = measure === "mass" ? mass(input, state, id) : numeric(input, state, id, "physical.volumeCm3");
    if (!item || item.value < 0) return undefined;
    value += item.value;
    confidence = Math.min(confidence, item.confidence);
  }
  return { value, confidence, fresh: false };
}

export function outgoing(input: CognitionInput, room: string | undefined): KnownConnection[] {
  return input.subjective.knownConnections.filter(edge =>
    edge.from === room && edge.traversable !== false && Number.isFinite(edge.distanceM) && edge.distanceM > 0);
}

export function shortestDistance(input: CognitionInput, from: string | undefined, to: string): number {
  if (!from) return Infinity;
  const pending = new Map([[from, 0]]);
  const settled = new Set<string>();
  while (pending.size) {
    const [position, distance] = [...pending].sort((a, b) => a[1] - b[1] || compareKey(a[0], b[0]))[0];
    if (position === to) return distance;
    pending.delete(position);
    settled.add(position);
    for (const edge of outgoing(input, position)) {
      const next = distance + edge.distanceM;
      if (!settled.has(edge.to) && next < (pending.get(edge.to) ?? Infinity)) pending.set(edge.to, next);
    }
  }
  return Infinity;
}

export function compareKey(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

export function metrics(input: CognitionInput, state: PredictedState): { values: Metrics; confidence: number } {
  const room = roomOf(state, input.subjective.agentId);
  const temperature = room && numeric(input, state, room, "environment.temperature");
  const wetness = room && numeric(input, state, room, "environment.wetness");
  const hazard = room && numeric(input, state, room, "environment.hazard");
  const featureKeys = new Set<string>();
  for (const [id, fields] of Object.entries(state.facts)) {
    const features = ["color", "shape", "pattern"].filter(key => typeof fields[`appearance.${key}`]?.value === "string");
    if (!features.length || visible(input, state, id) === undefined) continue;
    for (const key of features) featureKeys.add(`${key}:${fields[`appearance.${key}`].value}`);
  }
  const average = featureKeys.size
    ? [...featureKeys].reduce((sum, feature) => sum + (input.subjective.preferences[feature] ?? 0), 0) / featureKeys.size
    : 0;
  return {
    values: fulfillment(state.body, state.satisfaction, temperature ? temperature.value : 20,
      wetness ? wetness.value : 0.25, average, hazard ? hazard.value : 0),
    confidence: Math.min(temperature ? temperature.confidence : 0.5, wetness ? wetness.confidence : 0.5,
      hazard ? hazard.confidence : 1, state.seconds > 0 ? 0.8 : 1),
  };
}

export function candidateOperations(input: CognitionInput, state: PredictedState): Operation[] {
  const actorId = input.subjective.agentId;
  const room = roomOf(state, actorId);
  const candidates: Operation[] = outgoing(input, room).map(edge => ({ kind: "move", actorId, destinationId: edge.to }));
  const held = children(state, actorId, ["heldBy"]);
  if (room) candidates.push({ kind: "observe", actorId, targetId: room });
  for (const targetId of Object.keys(state.facts)) {
    if (idIsOtherEntity(input, state, targetId) && visible(input, state, targetId) !== undefined) {
      candidates.push({ kind: "observe", actorId, targetId });
      if (!held.includes(targetId)) candidates.push({ kind: "grasp", actorId, targetId });
      if (evidence(input, state, targetId, "information.present")?.value === true) {
        candidates.push({ kind: "read", actorId, targetId });
      }
      for (const item of held) {
        if (item === targetId) continue;
        if (evidence(input, state, targetId, "surface.present")?.value === true) {
          candidates.push({ kind: "place", actorId, targetId: item, destinationId: targetId, relation: "on" });
        }
        if (evidence(input, state, targetId, "container.isOpen")?.value === true) {
          candidates.push({ kind: "place", actorId, targetId: item, destinationId: targetId, relation: "inside" });
        }
      }
    }
  }
  for (const targetId of held) {
    const quantity = numeric(input, state, targetId, "nutrition.servings")?.value ?? 1;
    if (quantity > 0 && evidence(input, state, targetId, "nutrition.edible")?.value === true) {
      candidates.push({ kind: "consume", actorId, targetId, amount: Math.min(1, quantity) });
    }
  }
  for (const durationSec of [60, 300, 1800]) candidates.push({ kind: "rest", actorId, durationSec });
  candidates.push({ kind: "wait", actorId, durationSec: 60 });
  return candidates;
}

function idIsOtherEntity(input: CognitionInput, state: PredictedState, id: string): boolean {
  return id !== input.subjective.agentId && state.facts[id]?.location !== undefined &&
    state.facts[id].existence?.value !== false;
}

function elapsed(state: PredictedState, seconds: number, confidence: number, motion: "idle" | "move" | "rest" = "idle") {
  return {
    ...state, ...decayCognition(state.emotions, state.satisfaction, seconds),
    body: advanceBody(state.body, seconds / 3600, motion),
    seconds: state.seconds + seconds, confidence: Math.min(state.confidence, confidence),
  };
}

// This function is intentionally independent of ActualWorld and operation validation.
// Unknown essential conditions are rejected; estimates come from explicit prior knowledge.
export function predict(input: CognitionInput, state: PredictedState, op: Operation): PredictedState | undefined {
  const actorId = input.subjective.agentId;
  if (op.actorId !== actorId) return undefined;
  const room = roomOf(state, actorId);
  const held = children(state, actorId, ["heldBy"]);
  switch (op.kind) {
    case "move": {
      const edge = outgoing(input, room).find(edge => edge.to === op.destinationId);
      if (!edge || !Number.isFinite(input.abilities.speedMps) || !(input.abilities.speedMps > 0)) return undefined;
      const seconds = Math.max(1, Math.ceil(edge.distanceM / input.abilities.speedMps));
      const next = setFact(elapsed(state, seconds, edge.confidence, "move"), actorId, "location",
        `space:${edge.to}`, edge.confidence);
      // Arrival already triggers perception. Expect a single opportunity to
      // explore a previously unchecked room, not one reward per stale object.
      // Last-known temperature means the room was already explored. Its
      // current temperature is uncertain, but moving back and forth cannot
      // repeatedly predict the reward for discovering that same room.
      const novel = state.facts[edge.to]?.["environment.temperature"] === undefined && !state.explored.includes(edge.to);
      const viewed = Object.keys(next.facts).filter(id => visible(input, next, id) !== undefined);
      return {
        ...next,
        explored: [...new Set([...next.explored, edge.to, ...viewed])],
        satisfaction: novel ? { ...next.satisfaction, exploration: clamp(next.satisfaction.exploration + 0.20) } : next.satisfaction,
        confidence: novel ? Math.min(next.confidence, 0.5) : next.confidence,
      };
    }
    case "grasp": {
      const seen = visible(input, state, op.targetId);
      const movable = evidence(input, state, op.targetId, "physical.movable");
      const parents = locationPath(state, actorId)?.parents;
      if (seen === undefined || movable?.value !== true || op.targetId === actorId ||
          parents?.includes(op.targetId) || held.includes(op.targetId) ||
          String(state.facts[op.targetId]?.location?.value).startsWith("heldBy:") ||
          held.length >= input.abilities.capacityCount) return undefined;
      const weight = load(input, state, [...held, op.targetId], "mass");
      if (!weight || weight.value > input.abilities.maxLoadG) return undefined;
      const confidence = Math.min(seen, movable.confidence, weight.confidence);
      return setFact(elapsed(state, 1, confidence), op.targetId, "location", `heldBy:${actorId}`, confidence);
    }
    case "place": {
      if (!held.includes(op.targetId) || op.targetId === op.destinationId ||
          locationPath(state, op.destinationId)?.parents.includes(op.targetId)) return undefined;
      const seen = visible(input, state, op.destinationId);
      const supported = evidence(input, state, op.destinationId, op.relation === "on" ? "surface.present" : "container.isOpen");
      const capacity = numeric(input, state, op.destinationId, op.relation === "on" ? "surface.maxLoadG" : "container.capacityCm3");
      const occupants = children(state, op.destinationId, [op.relation]);
      const total = load(input, state, [...occupants, op.targetId], op.relation === "on" ? "mass" : "volume");
      if (seen === undefined || supported?.value !== true || !capacity || !total || total.value > capacity.value) return undefined;
      const confidence = Math.min(seen, supported.confidence, capacity.confidence, total.confidence);
      return setFact(elapsed(state, 2, confidence), op.targetId, "location", `${op.relation}:${op.destinationId}`, confidence);
    }
    case "consume": {
      const edible = evidence(input, state, op.targetId, "nutrition.edible");
      const energy = numeric(input, state, op.targetId, "nutrition.expectedEnergy");
      const hydration = numeric(input, state, op.targetId, "nutrition.expectedHydration");
      const quantity = numeric(input, state, op.targetId, "nutrition.servings");
      const servings = quantity?.value ?? 1;
      const hydrationGain = hydration?.value ?? 0;
      if (!held.includes(op.targetId) || edible?.value !== true || !energy ||
          energy.value < 0 || energy.value > 1 || hydrationGain < 0 || hydrationGain > 1 ||
          !Number.isFinite(op.amount) || op.amount <= 0 || op.amount > servings) return undefined;
      if (op.amount === servings && children(state, op.targetId, ["on", "inside", "heldBy"]).length) return undefined;
      const confidence = Math.min(edible.confidence, energy.confidence, hydration?.confidence ?? 0.5, quantity?.confidence ?? 0.5);
      let next = elapsed(state, Math.max(1, Math.ceil(180 * op.amount)), confidence);
      next = { ...next, body: {
        ...next.body, energy: clamp(next.body.energy + energy.value * op.amount),
        hydration: clamp(next.body.hydration + hydrationGain * op.amount),
      } };
      next = setFact(next, op.targetId, "nutrition.servings", servings - op.amount, confidence);
      if (servings === op.amount) {
        next = setFact(next, op.targetId, "existence", false, confidence);
        next = setFact(next, op.targetId, "location", null, confidence);
      }
      return next;
    }
    case "observe":
    case "read": {
      const seen = op.targetId === room ? 1 : visible(input, state, op.targetId);
      if (seen === undefined) return undefined;
      let confidence = seen;
      if (op.kind === "read") {
        const readable = evidence(input, state, op.targetId, "information.present");
        const publicSource = evidence(input, state, op.targetId, "information.public");
        if (readable?.value !== true || !held.includes(op.targetId) && publicSource?.value !== true) return undefined;
        confidence = Math.min(confidence, readable.confidence, held.includes(op.targetId) ? 1 : publicSource!.confidence);
      }
      const newInformation = op.kind === "read"
        ? state.facts[op.targetId]?.["information.read"]?.value !== true
        : op.targetId === room
          ? state.facts[op.targetId]?.["environment.temperature"] === undefined
          : !state.facts[op.targetId]?.existence?.fresh || !state.facts[op.targetId]?.location?.fresh;
      // Seeing a book and reading its contents are different opportunities.
      const opportunity = op.kind === "read" ? `read:${op.targetId}` : op.targetId;
      const novel = newInformation && !state.explored.includes(opportunity);
      const next = elapsed(state, op.kind === "read" ? 300 : 5, novel ? Math.min(confidence, 0.5) : confidence);
      // Only the expected exploration satisfaction changes. No unknown content is generated.
      return novel ? {
        ...next, explored: [...next.explored, opportunity],
        satisfaction: { ...next.satisfaction, exploration: clamp(next.satisfaction.exploration + 0.20) },
      } : next;
    }
    case "rest":
      if (!room || evidence(input, state, room, "environment.safeToRest")?.value === false ||
          !Number.isSafeInteger(op.durationSec) || op.durationSec < 1 || op.durationSec > 1800) return undefined;
      return elapsed(state, op.durationSec, 1, "rest");
    case "routine":
      if (room !== op.place || !Number.isSafeInteger(op.durationSec) || op.durationSec < 1 || op.durationSec > 1800) return undefined;
      return elapsed(state, op.durationSec, 1);
    case "wait":
      if (!Number.isSafeInteger(op.durationSec) || op.durationSec < 1 || op.durationSec > 60) return undefined;
      return elapsed(state, op.durationSec, 1);
  }
}
