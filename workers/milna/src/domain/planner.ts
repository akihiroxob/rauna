import type { Observation } from "./belief.js";
import { dimensions, needs, valuationWeights, value, type Commitment, type Dimension, type Goal, type Metrics } from "./cognition-state.js";
import type { Operation } from "./operations.js";
import {
  candidateOperations, compareKey, evidence, initialPrediction, metrics, predict, roomOf, shortestDistance,
  type CognitionInput, type PredictedState,
} from "./planning-model.js";
import { worldTime, type WorldTime } from "./time.js";
import { advanceBody, clamp, energyCritical, fatigueCritical } from "./world-laws.js";

export const searchLimits = { width: 8, depth: 5, evaluations: 1000, seconds: 1800 } as const;

export interface ExpectedOutcome {
  confidence: number;
  metrics: Partial<Metrics>;
  expectedFacts: readonly Observation[];
}

export interface PlanCandidate {
  goal: Goal;
  plan: readonly Operation[];
  durationSec: number;
  score: number;
  progress: number;
  status: "complete" | "partial";
  expectedOutcome: ExpectedOutcome;
}

export interface Decision {
  metrics: Metrics | null;
  needs: Metrics | null;
  weights: Metrics | null;
  goals: readonly Goal[];
  candidates: readonly PlanCandidate[];
  selected: PlanCandidate | { plan: readonly Operation[]; status: "wait"; goal: null; expectedOutcome: null };
  reason: "need" | "schedule" | "safety" | "idle";
  evaluations: number;
  unplannedCommitments: readonly string[];
}

type Node = {
  state: PredictedState;
  plan: readonly Operation[];
  key: string;
  score: number;
  progress: number;
  rank: number;
  values: Metrics;
};

function active(commitment: Commitment, at: WorldTime): boolean {
  return commitment.status !== "completed" && commitment.status !== "missed" && commitment.status !== "cancelled" &&
    commitment.startsAt <= at && at < commitment.endsAt;
}

function eligible(commitment: Commitment, input: CognitionInput, state: PredictedState): boolean {
  const at = input.subjective.at;
  if (active(commitment, at)) return true;
  if (commitment.status !== "pending" || commitment.startsAt <= at || !commitment.locationId) return false;
  const distance = shortestDistance(input, roomOf(state, input.subjective.agentId), commitment.locationId);
  if (!Number.isFinite(distance) || !(input.abilities.speedMps > 0)) return false;
  const remaining = commitment.startsAt - at;
  return remaining <= 1800 && remaining <= Math.ceil(distance / input.abilities.speedMps) + 60;
}

function metricGoal(dimension: Dimension, start: Metrics, weights: Metrics): Goal {
  return { dimension, priority: weights[dimension] * (1 - start[dimension]),
    condition: { kind: "metric", key: dimension, atLeast: Math.min(1, start[dimension] + 0.15) } };
}

function goalKey(goal: Goal): string {
  return JSON.stringify([goal.required ?? "", goal.dimension, goal.commitmentId ?? "", goal.condition]);
}

function descendingScore(a: number, b: number): number {
  return Math.abs(b - a) <= 1e-9 ? 0 : b - a;
}

function orderGoals(a: Goal, b: Goal): number {
  const rank = (goal: Goal) => goal.required === "safety" ? 0 : goal.required === "schedule" ? 1 : 2;
  return rank(a) - rank(b) || descendingScore(a.priority, b.priority) || compareKey(goalKey(a), goalKey(b));
}

export function generateGoals(input: CognitionInput, state: PredictedState, start: Metrics, weights: Metrics): Goal[] {
  const goals: Goal[] = dimensions.filter(dimension => 1 - start[dimension] >= 0.2 - 1e-9)
    .map(dimension => metricGoal(dimension, start, weights))
    .sort(orderGoals).slice(0, 3);
  const urgent: Dimension[] = [];
  if (energyCritical(state.body.energy)) urgent.push("nutrition");
  if (fatigueCritical(state.body.fatigue)) urgent.push("rest");
  for (const dimension of urgent) {
    const existing = goals.findIndex(goal => goal.dimension === dimension);
    if (existing >= 0) goals.splice(existing, 1);
    // Emergency goals first recover past the explicit safety threshold.
    goals.push({ ...metricGoal(dimension, start, weights), required: "safety",
      condition: { kind: "metric", key: dimension, atLeast: 0.10 } });
  }
  const room = roomOf(state, input.subjective.agentId);
  for (const commitment of input.commitments) {
    if (!eligible(commitment, input, state)) continue;
    if (commitment.locationId && commitment.locationId !== room) {
      const distance = shortestDistance(input, room, commitment.locationId);
      const earliest = input.subjective.at + Math.ceil(distance / input.abilities.speedMps);
      // Get there by the start when possible; if already late, do not plan
      // optional detours that postpone the earliest known arrival further.
      const deadline = worldTime(Math.min(commitment.endsAt - 1, Math.max(commitment.startsAt, earliest)));
      goals.push({
        dimension: "social", priority: commitment.importance, required: "schedule", commitmentId: commitment.id,
        condition: { kind: "fact", subjectId: input.subjective.agentId, predicate: "location", value: `space:${commitment.locationId}` },
        deadline,
      });
    } else if (active(commitment, input.subjective.at) && commitment.purpose === "sleep") {
      // Use elapsed rest as part of the scheduled goal even after fatigue
      // reaches zero. Each plan covers at most the normal prediction horizon.
      const minimumRestSeconds = Math.min(searchLimits.seconds, commitment.endsAt - input.subjective.at);
      const rested = advanceBody(state.body, minimumRestSeconds / 3600, "rest");
      goals.push({
        ...metricGoal("rest", start, weights), priority: commitment.importance,
        condition: { kind: "metric", key: "rest", atLeast: 1 - rested.fatigue },
        minimumRestSeconds, required: "schedule", commitmentId: commitment.id, deadline: commitment.endsAt,
      });
    }
  }
  return goals.sort(orderGoals);
}

export function operationKey(op: Operation): string {
  // Build keys from the discriminant and ordered arguments, independent of locale
  // and the property insertion order of input JSON.
  switch (op.kind) {
    case "move": return JSON.stringify([op.kind, op.actorId, op.destinationId]);
    case "grasp": case "observe": case "read": return JSON.stringify([op.kind, op.actorId, op.targetId]);
    case "place": return JSON.stringify([op.kind, op.actorId, op.targetId, op.destinationId, op.relation]);
    case "consume": return JSON.stringify([op.kind, op.actorId, op.targetId, op.amount]);
    case "rest": case "wait": return JSON.stringify([op.kind, op.actorId, op.durationSec]);
    case "routine": return JSON.stringify([op.kind, op.actorId, op.place, op.eventId, op.durationSec]);
  }
}

function progress(input: CognitionInput, goal: Goal, start: Node, node: Node): number {
  const condition = goal.condition;
  if (condition.kind === "metric") {
    const initial = start.values[condition.key];
    return clamp((node.values[condition.key] - initial) / Math.max(1e-9, condition.atLeast - initial));
  }
  if (node.state.facts[condition.subjectId]?.[condition.predicate]?.value === condition.value) return 1;
  if (condition.predicate !== "location" || typeof condition.value !== "string" || !condition.value.startsWith("space:")) return 0;
  const destination = condition.value.slice(6);
  const from = shortestDistance(input, roomOf(start.state, condition.subjectId), destination);
  const remaining = shortestDistance(input, roomOf(node.state, condition.subjectId), destination);
  return Number.isFinite(from) && from > 0 && Number.isFinite(remaining) ? clamp(1 - remaining / from) : 0;
}

function satisfied(goal: Goal, node: Node): boolean {
  const condition = goal.condition;
  if (condition.kind === "fact") return node.state.facts[condition.subjectId]?.[condition.predicate]?.value === condition.value;
  if (goal.minimumRestSeconds !== undefined && node.plan.reduce((seconds, op) => seconds + (op.kind === "rest" ? op.durationSec : 0), 0) < goal.minimumRestSeconds) return false;
  if (goal.required === "schedule" && goal.dimension === "rest" && !node.plan.some(op => op.kind === "rest")) return false;
  return node.values[condition.key] >= condition.atLeast - 1e-9;
}

function permits(input: CognitionInput, goal: Goal, state: PredictedState, op: Operation, body = state.body): boolean {
  if (goal.minimumRestSeconds !== undefined) return op.kind === "rest";
  if (op.kind === "wait" || op.kind === "rest") return true;
  const foodOrSafety = goal.dimension === "nutrition" || goal.dimension === "safety";
  const room = roomOf(state, input.subjective.agentId);
  const needsSafePlace = goal.dimension === "rest" && room !== undefined &&
    evidence(input, state, room, "environment.safeToRest")?.value === false;
  const requiredMovement = op.kind === "move" &&
    (foodOrSafety || goal.required === "schedule" && goal.condition.kind === "fact" || needsSafePlace);
  if (fatigueCritical(body.fatigue)) {
    return requiredMovement || foodOrSafety && energyCritical(body.energy) &&
      (op.kind === "grasp" || op.kind === "place" || op.kind === "consume");
  }
  if (energyCritical(body.energy)) {
    return requiredMovement || foodOrSafety && (op.kind === "grasp" || op.kind === "place" || op.kind === "consume");
  }
  return true;
}

// Rest and wait reuse the same immutable fact map. Serialize its positions
// once instead of sorting and serializing them at every beam-search node.
const positionKeys = new WeakMap<PredictedState["facts"], string>();

function stateKey(state: PredictedState): string {
  const round = (value: number) => Math.round(value * 1e6);
  let positions = positionKeys.get(state.facts);
  if (positions === undefined) {
    positions = JSON.stringify(Object.keys(state.facts).sort(compareKey).map(id => {
      const fields = state.facts[id];
      const remaining = fields["nutrition.servings"]?.value;
      return [id, fields.location?.value, fields.existence?.value,
        typeof remaining === "number" ? round(remaining) : remaining];
    }));
    positionKeys.set(state.facts, positions);
  }
  return positions + JSON.stringify([
    Object.values(state.body).map(round), Object.values(state.satisfaction).map(round),
    state.seconds, [...state.explored].sort(compareKey),
  ]);
}

function compareNode(a: Node, b: Node): number {
  return descendingScore(a.rank, b.rank) || compareKey(a.key, b.key);
}

function expectedOutcome(input: CognitionInput, initial: PredictedState, node: Node): ExpectedOutcome {
  const expectedFacts: Observation[] = [];
  const observedAt = worldTime(input.subjective.at + node.state.seconds);
  for (const [subjectId, fields] of Object.entries(node.state.facts)) {
    for (const predicate of ["location", "existence", "nutrition.servings"]) {
      const fact = fields[predicate];
      if (!fact || fact.value === initial.facts[subjectId]?.[predicate]?.value) continue;
      expectedFacts.push({
        subjectId, predicate, value: fact.value, observedAt, source: "inference",
        confidence: Math.min(node.state.confidence, fact.confidence),
      });
    }
  }
  return { confidence: node.state.confidence, metrics: node.values, expectedFacts };
}

// Record the expectation for the individual operation at its actual start.
// Comparing a step with the outcome of a whole plan would create false surprise.
export function predictStepOutcome(input: CognitionInput, operation: Operation): ExpectedOutcome | null {
  const initial = initialPrediction(input);
  const predicted = initial && predict(input, initial, operation);
  if (!initial || !predicted) return null;
  const forecast = metrics(input, predicted);
  const state = { ...predicted, confidence: Math.min(predicted.confidence, forecast.confidence) };
  const outcome = expectedOutcome(input, initial, {
    state, plan: [operation], key: operationKey(operation), values: forecast.values, score: 0, progress: 0, rank: 0,
  });
  const observedAt = worldTime(input.subjective.at + state.seconds);
  const expectedFacts = [...outcome.expectedFacts];
  for (const [key, value] of Object.entries(state.body)) {
    expectedFacts.push({
      subjectId: input.subjective.agentId, predicate: `body.${key}`, value, observedAt,
      source: "inference", confidence: state.confidence,
    });
  }
  if (operation.kind === "consume") {
    const taste = evidence(input, initial, operation.targetId, "nutrition.taste") ??
      evidence(input, initial, operation.targetId, "nutrition.expectedTaste");
    if (typeof taste?.value === "string") expectedFacts.push({
      subjectId: operation.targetId, predicate: "nutrition.taste", value: taste.value, observedAt,
      confidence: Math.min(state.confidence, taste.confidence), source: "inference",
    });
  }
  return { ...outcome, expectedFacts };
}

function candidate(input: CognitionInput, goal: Goal, initial: PredictedState, node: Node, status: PlanCandidate["status"]): PlanCandidate {
  return { goal, plan: node.plan, durationSec: node.state.seconds, score: node.score, progress: node.progress,
    status, expectedOutcome: expectedOutcome(input, initial, node) };
}

function compareCandidate(a: PlanCandidate, b: PlanCandidate): number {
  const order = (goal: Goal) => goal.required === "safety" ? 0 : goal.required === "schedule" ? 1 : 2;
  const completion = (candidate: PlanCandidate) => candidate.goal.required && candidate.status === "partial" ? 1 : 0;
  return order(a.goal) - order(b.goal) || completion(a) - completion(b) || descendingScore(a.score, b.score) ||
    compareKey(a.plan.map(operationKey).join("|"), b.plan.map(operationKey).join("|")) ||
    compareKey(goalKey(a.goal), goalKey(b.goal));
}

function canImproveMetric(input: CognitionInput, goal: Goal, initial: PredictedState): boolean {
  if (goal.condition.kind !== "metric" || goal.required === "schedule") return true;
  const dimension = goal.condition.key;
  // The predicted primitive operations cannot improve social satisfaction;
  // conversation is an external event. With no known food, prediction cannot
  // invent a meal or improve nutrition through waiting.
  if (dimension === "social") return false;
  if ((dimension === "exploration" || dimension === "comfort") &&
      (energyCritical(initial.body.energy) || fatigueCritical(initial.body.fatigue))) return false;
  if (dimension === "exploration") {
    const room = roomOf(initial, input.subjective.agentId);
    if (room && initial.facts[room]?.["environment.temperature"] === undefined ||
        input.subjective.knownConnections.some(edge => initial.facts[edge.to]?.["environment.temperature"] === undefined)) return true;
    return Object.entries(initial.facts).some(([id, fields]) => roomOf(initial, id) !== undefined &&
      (evidence(input, initial, id, "information.present")?.value === true && fields["information.read"]?.value !== true ||
       !fields.existence?.fresh || !fields.location?.fresh));
  }
  if (dimension === "nutrition" || dimension === "safety") {
    const room = roomOf(initial, input.subjective.agentId);
    if (dimension === "safety" && room &&
        Number(evidence(input, initial, room, "environment.hazard")?.value ?? 0) > 0) return true;
    const gain = dimension === "nutrition" ? "nutrition.expectedEnergy" : "nutrition.expectedHydration";
    return Object.keys(initial.facts).some(id => roomOf(initial, id) !== undefined &&
      evidence(input, initial, id, "nutrition.edible")?.value === true &&
      Number(evidence(input, initial, id, gain)?.value ?? 0) > 0);
  }
  return true;
}

export function plan(input: CognitionInput): Decision {
  const predicted = initialPrediction(input);
  // Already-confirmed absent objects remain in Belief and Memory, but no
  // generated operation can use them. Keep them out of the search branches.
  const initial = predicted && { ...predicted,
    facts: Object.fromEntries(Object.entries(predicted.facts).filter(([, fields]) => fields.existence?.value !== false)) };
  const wait = { plan: [{ kind: "wait", actorId: input.subjective.agentId, durationSec: 60 } as const],
    status: "wait" as const, goal: null, expectedOutcome: null };
  if (!initial) return { metrics: null, needs: null, weights: null, goals: [], candidates: [], selected: wait,
    reason: "idle", evaluations: 0, unplannedCommitments: [] };
  const initialMetrics = metrics(input, initial).values;
  const atSchool = input.commitments.some(commitment => commitment.purpose === "school" &&
    active(commitment, input.subjective.at) && commitment.locationId === roomOf(initial, input.subjective.agentId));
  const weights = valuationWeights(initialMetrics, input.personality, input.emotions, atSchool);
  const initialValue = value(initialMetrics, weights);
  const goals = generateGoals(input, initial, initialMetrics, weights);
  const start: Node = { state: initial, plan: [], key: "", score: 0, progress: 0, rank: 0, values: initialMetrics };
  const candidates: PlanCandidate[] = [];
  let evaluations = 0;
  for (const goal of goals) {
    if (!canImproveMetric(input, goal, initial)) continue;
    let beam = [start];
    const seen = new Map<string, Node>();
    let bestComplete: Node | undefined;
    let bestPartial: Node | undefined;
    function extend(node: Node, op: Operation): Node | undefined {
      if (evaluations >= searchLimits.evaluations || !permits(input, goal, node.state, op)) return undefined;
      evaluations++;
      let prediction = predict(input, node.state, op);
      if (!prediction || prediction.seconds > searchLimits.seconds || !permits(input, goal, node.state, op, prediction.body) ||
          (goal.deadline !== undefined && input.subjective.at + prediction.seconds > goal.deadline)) return undefined;
      const forecast = metrics(input, prediction);
      prediction = { ...prediction, confidence: Math.min(prediction.confidence, forecast.confidence) };
      const score = value(forecast.values, weights) - initialValue -
        0.002 * (prediction.seconds / 60) - 0.05 * (1 - prediction.confidence);
      const next: Node = { state: prediction, plan: [...node.plan, op], key: node.key + "|" + operationKey(op),
        score, values: forecast.values, progress: 0, rank: score };
      next.progress = progress(input, goal, start, next);
      next.rank = score + 0.15 * next.progress;
      return next;
    }
    function considerComplete(next: Node) {
      if (!bestComplete || (descendingScore(next.score, bestComplete.score) || compareKey(next.key, bestComplete.key)) < 0) bestComplete = next;
    }
    // Recall only compatible fixed operation sequences. They pass through the
    // same subjective prediction, safety, deadline and valuation as fresh plans.
    for (const skill of input.skills ?? []) {
      if (skill.goal.dimension !== goal.dimension || skill.operations.length > searchLimits.depth ||
          !skill.preconditions.every(fact => {
            const known = evidence(input, initial, fact.subjectId, fact.predicate);
            return known?.fresh && known.value === fact.value;
          })) continue;
      let node: Node | undefined = start;
      for (const op of skill.operations) {
        node = node && extend(node, op);
        if (!node) break;
      }
      if (node && satisfied(goal, node)) considerComplete(node);
    }
    for (let depth = 1; depth <= searchLimits.depth && beam.length && evaluations < searchLimits.evaluations; depth++) {
      const children = new Map<string, Node>();
      for (const node of beam) {
        const operations = goal.minimumRestSeconds === undefined
          ? candidateOperations(input, node.state)
          : [{ kind: "rest", actorId: input.subjective.agentId, durationSec: goal.minimumRestSeconds } as const];
        operations.sort((a, b) => compareKey(operationKey(a), operationKey(b)));
        for (const op of operations) {
          if (evaluations >= searchLimits.evaluations) break;
          const next = extend(node, op);
          if (!next) continue;
          const { score } = next;
          if (satisfied(goal, next)) {
            considerComplete(next);
            continue;
          }
          if (next.progress > 0 && (score > 0 || goal.required === "schedule" && goal.condition.kind === "fact")) {
            if (!bestPartial || compareNode(next, bestPartial) < 0) bestPartial = next;
          }
          const key = stateKey(next.state);
          const previous = seen.get(key);
          if (previous && compareNode(previous, next) <= 0) continue;
          seen.set(key, next);
          children.set(key, next);
        }
      }
      beam = [...children.values()].sort(compareNode).slice(0, searchLimits.width);
    }
    if (bestComplete) candidates.push(candidate(input, goal, initial, bestComplete, "complete"));
    if (bestPartial) candidates.push(candidate(input, goal, initial, bestPartial, "partial"));
  }
  // For each required goal prefer reaching its condition over stopping partway.
  // For optional goals every selected plan must have positive shared value.
  const selectable = candidates.filter(candidate =>
    (candidate.goal.required !== undefined || candidate.score > 0) &&
    (!candidate.goal.required || candidate.status === "complete" || !candidates.some(other =>
      other.goal === candidate.goal && other.status === "complete" && (other.goal.required || other.score > 0))));
  const selected = selectable.sort(compareCandidate)[0] ?? wait;
  const unplannedCommitments = goals.filter(goal => goal.commitmentId !== undefined &&
    (selected.goal !== goal || selected.status !== "complete"))
    .map(goal => goal.commitmentId!);
  return { metrics: initialMetrics, needs: needs(initialMetrics), weights, goals, candidates: candidates.sort(compareCandidate),
    selected, reason: selected.goal?.required ?? (selected.goal ? "need" : "idle"), evaluations, unplannedCommitments };
}
