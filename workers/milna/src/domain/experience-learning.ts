import { sha256 } from "@noble/hashes/sha256";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils";
import type { Observation, PerceptionRecord } from "./belief.js";
import type { Emotion, Satisfaction } from "./cognition-state.js";
import { learnPreference } from "./experience.js";
import type { OperationEvent } from "./operation-execution.js";
import type { ExpectedOutcome } from "./planner.js";
import type { WorldTime } from "./time.js";
import { clamp } from "./world-laws.js";

export function stableId(tuple: readonly unknown[]): string {
  return bytesToHex(sha256(utf8ToBytes(JSON.stringify(tuple).normalize("NFC"))));
}

export interface SensoryReward {
  reward: number;
  danger?: number;
  anger?: boolean;
}

export type SensoryRewards = Readonly<Record<string, SensoryReward>>;

export interface Experience {
  id: string;
  agentId: string;
  startedAt: WorldTime;
  endedAt: WorldTime;
  causeActivityIds: readonly string[];
  observed: readonly Observation[];
  expected: ExpectedOutcome | null;
  valence: number;
  featureRewards: readonly { key: string; value: number }[];
  novelty: number;
  summary: string;
}

export interface ExperienceEvaluation {
  kind: "operation" | "observation" | "conversation";
  experience: Experience;
  operationId?: string;
  predictionError: number;
  observedDanger: number;
  anger: boolean;
  explorationGain: number;
  socialGain?: number;
  learning: number;
}

export interface FeatureStatistics {
  count: number;
  mean: number;
  lastOccurredAt: WorldTime;
}

export interface LearningHistory {
  id: string;
  occurredAt: WorldTime;
  stateType: "preference" | "emotion" | "satisfaction";
  stateKey: string;
  before: number;
  after: number;
  activityId: string;
}

export interface LearningState {
  stats: Readonly<Record<string, FeatureStatistics>>;
  // Loaded receipt digests and seen fact keys belong to durable history. Only
  // the delta is copied while a single batch is running.
  receipts: Readonly<Record<string, string>>;
  newReceipts: Readonly<Record<string, string>>;
  seen: ReadonlySet<string>;
  newSeen: Readonly<Record<string, WorldTime>>;
  history: readonly LearningHistory[];
}

export interface CognitiveLearningState {
  preferences: Readonly<Record<string, number>>;
  emotions: Emotion;
  satisfaction: Satisfaction;
  learning: LearningState;
}

export interface ObservedEvidence {
  activityId: string;
  record: PerceptionRecord;
  novel: boolean;
}

// Continuous sensations remain in Belief and Activity. Their changing numeric
// readings are not a succession of new discoveries that award exploration.
export function noveltyKey(fact: Observation): string | undefined {
  if (fact.predicate.startsWith("body.") || ["environment.temperature", "environment.wetness"].includes(fact.predicate)) return undefined;
  return stableId([fact.subjectId, fact.predicate, fact.value]);
}

export function openLearning(initial: readonly Observation[] = []): LearningState {
  const newSeen: Record<string, WorldTime> = {};
  for (const observation of initial) {
    const key = noveltyKey(observation);
    if (key && !Object.hasOwn(newSeen, key)) newSeen[key] = observation.observedAt;
  }
  return { stats: {}, receipts: {}, newReceipts: {}, seen: new Set(), newSeen, history: [] };
}

export function registerObservations(
  state: LearningState, observations: readonly { activityId: string; record: PerceptionRecord }[],
): { learning: LearningState; observed: ObservedEvidence[] } {
  const newSeen = { ...state.newSeen };
  const observed = observations.map(input => {
    const key = input.record.accepted ? noveltyKey(input.record.fact) : undefined;
    const novel = key !== undefined && !state.seen.has(key) && !Object.hasOwn(newSeen, key);
    if (novel) newSeen[key] = input.record.fact.observedAt;
    return { ...input, novel };
  });
  return { learning: { ...state, newSeen }, observed };
}

function featureKey(fact: Observation): string | undefined {
  if (typeof fact.value !== "string") return undefined;
  if (fact.predicate === "nutrition.taste") return `taste:${fact.value}`;
  if (fact.predicate.startsWith("appearance.")) return `${fact.predicate.slice("appearance.".length)}:${fact.value}`;
  if (fact.predicate === "contact") return `contact:${fact.value}`;
  return undefined;
}

function meaningful(input: ObservedEvidence): boolean {
  const { fact, agentId } = input.record;
  if (fact.subjectId === agentId && ["kind", "location", "surface.present"].includes(fact.predicate)) return false;
  return input.novel && !["existence", "label", "information.read"].includes(fact.predicate) &&
    !(fact.predicate === "appearance.pattern" && fact.value === null);
}

function predictionError(expected: ExpectedOutcome | null, observed: readonly Observation[]): number {
  let error = 0;
  for (const fact of expected?.expectedFacts ?? []) {
    const actual = observed.find(item => item.subjectId === fact.subjectId && item.predicate === fact.predicate);
    if (!actual) continue;
    // Body and the other numeric expectations use their normalized state units.
    const difference = typeof fact.value === "number" && typeof actual.value === "number"
      ? clamp(Math.abs(fact.value - actual.value)) : Number(fact.value !== actual.value);
    error = Math.max(error, difference);
  }
  return error;
}

function evaluate(
  kind: ExperienceEvaluation["kind"], agentId: string, startedAt: WorldTime, endedAt: WorldTime,
  causeId: string, linked: readonly ObservedEvidence[], expected: ExpectedOutcome | null,
  rewards: SensoryRewards, operation?: OperationEvent,
): ExperienceEvaluation {
  const observed = linked.filter(item => item.record.accepted).map(item => ({ ...item.record.fact }));
  const grouped = new Map<string, number[]>();
  let danger = 0;
  let anger = false;
  let tasteReward: number | undefined;
  let newClaim = false;
  for (const item of linked) {
    const fact = item.record.fact;
    if (!item.record.accepted) continue;
    const key = featureKey(fact);
    const reward = key && Object.hasOwn(rewards, key) ? rewards[key] : undefined;
    const direct = fact.source === "perception" && fact.confidence >= 0.95;
    const successfulTaste = fact.predicate === "nutrition.taste" &&
      operation?.status === "completed" && operation.operation.kind === "consume";
    const actualContact = fact.predicate === "contact";
    if (direct && reward && (successfulTaste || actualContact || item.novel && fact.predicate.startsWith("appearance."))) {
      const values = grouped.get(key!);
      if (values) values.push(reward.reward);
      else grouped.set(key!, [reward.reward]);
      if (successfulTaste) tasteReward = reward.reward;
      danger = Math.max(danger, reward.danger ?? 0);
      anger ||= reward.anger === true;
    }
    if (direct && fact.predicate === "environment.hazard" && typeof fact.value === "number") danger = Math.max(danger, clamp(fact.value));
    if (operation?.status === "completed" && operation.operation.kind === "read" && item.novel &&
        fact.sourceRef !== undefined && fact.predicate !== "information.read") newClaim = true;
  }
  const featureRewards = [...grouped].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
    .map(([key, values]) => ({ key, value: values.reduce((sum, v) => sum + v, 0) / values.length }));
  const failed = operation?.status === "failed";
  const valence = failed ? -0.3 : tasteReward ?? (newClaim ? 0.6 : featureRewards.length
    ? featureRewards.reduce((sum, item) => sum + item.value, 0) / featureRewards.length : 0);
  const novelty = Number(linked.some(meaningful));
  const explores = kind === "observation" || operation?.operation.kind === "observe" ||
    operation?.operation.kind === "read" || operation?.operation.kind === "move" || operation?.operation.kind === "grasp";
  const operationId = operation?.id;
  return {
    kind, ...(operationId ? { operationId } : {}),
    experience: {
      id: stableId([agentId, operationId ?? causeId, kind, 0]),
      agentId, startedAt, endedAt, causeActivityIds: [...new Set([causeId, ...linked.map(item => item.activityId)])],
      observed, expected, valence, featureRewards, novelty,
      summary: operation ? `${operation.operation.kind}:${operation.status}` : `observation:${linked[0].record.fact.predicate}`,
    },
    predictionError: failed && operation.reason !== "interrupted" && expected ? 1 : predictionError(expected, observed),
    observedDanger: danger, anger, explorationGain: novelty && explores && !failed ? 0.15 : 0,
    learning: newClaim ? 1 : featureRewards.length ? 0.5 : 0,
  };
}

export function evaluateOperation(
  agentId: string, event: OperationEvent, startedAt: WorldTime, activityId: string,
  observed: readonly ObservedEvidence[], expected: ExpectedOutcome | null, rewards: SensoryRewards,
): ExperienceEvaluation {
  if (event.status === "started") throw new Error("An operation start is not an experience");
  return evaluate("operation", agentId, startedAt, event.at, activityId, observed, expected, rewards, event);
}

export function evaluateObservation(input: ObservedEvidence, rewards: SensoryRewards): ExperienceEvaluation | undefined {
  // A newly observed fact, or a concrete danger/contact, can create an
  // experience. Repeated unchanged views and continuous sensations do not.
  const fact = input.record.fact;
  if (!input.record.accepted || !meaningful(input)) return undefined;
  return evaluate("observation", input.record.agentId, fact.observedAt, fact.observedAt,
    input.activityId, [input], null, rewards);
}

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
      .map(([key, entry]) => [key, canonical(entry)]));
  }
  return value;
}

export function experienceFingerprint(evaluation: ExperienceEvaluation): string {
  return stableId([canonical(evaluation)]);
}

export function applyExperience<T extends CognitiveLearningState>(state: T, evaluation: ExperienceEvaluation): T {
  const experience = evaluation.experience;
  const id = experience.id;
  const fingerprint = experienceFingerprint(evaluation);
  const previousReceipt = state.learning.newReceipts[id] ?? state.learning.receipts[id];
  if (previousReceipt !== undefined) {
    if (previousReceipt !== fingerprint) throw new Error("Experience ID collision");
    return state;
  }
  const stats = { ...state.learning.stats };
  const preferences = { ...state.preferences };
  const history: LearningHistory[] = [];
  function track(stateType: LearningHistory["stateType"], stateKey: string, before: number, after: number) {
    const difference = Math.abs(after - before);
    if (stateType === "preference" ? difference <= 1e-9 : difference < 0.05 - 1e-9) return;
    history.push({
      id: stableId([experience.agentId, id, stateType, stateKey]), occurredAt: experience.endedAt,
      stateType, stateKey, before, after, activityId: id,
    });
  }
  const rewarded = new Set<string>();
  for (const { key, value } of experience.featureRewards) {
    if (rewarded.has(key)) throw new Error("Duplicate feature reward in experience");
    rewarded.add(key);
    const prior = preferences[key] ?? 0;
    const previous = stats[key];
    const result = learnPreference({ score: prior, count: previous?.count ?? 0, mean: previous?.mean ?? 0 }, value);
    preferences[key] = result.score;
    stats[key] = { count: result.count, mean: result.mean, lastOccurredAt: experience.endedAt };
    track("preference", key, prior, result.score);
  }
  const emotions: Emotion = {
    joy: clamp(state.emotions.joy + 0.25 * Math.max(0, experience.valence)),
    sadness: clamp(state.emotions.sadness + 0.25 * Math.max(0, -experience.valence)),
    fear: clamp(state.emotions.fear + 0.25 * evaluation.observedDanger),
    surprise: clamp(state.emotions.surprise + 0.30 * evaluation.predictionError),
    anger: clamp(state.emotions.anger + (evaluation.anger ? 0.15 : 0)),
  };
  const satisfaction = { exploration: clamp(state.satisfaction.exploration + evaluation.explorationGain),
    social: clamp(state.satisfaction.social + (evaluation.socialGain ?? 0)) };
  for (const key of Object.keys(emotions) as (keyof Emotion)[]) track("emotion", key, state.emotions[key], emotions[key]);
  track("satisfaction", "exploration", state.satisfaction.exploration, satisfaction.exploration);
  track("satisfaction", "social", state.satisfaction.social, satisfaction.social);
  return {
    ...state, preferences, emotions, satisfaction,
    learning: { ...state.learning, stats, history: [...state.learning.history, ...history],
      newReceipts: { ...state.learning.newReceipts, [id]: fingerprint } },
  };
}
