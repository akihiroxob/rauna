import type { BeliefState, PerceptionRecord } from "../domain/belief.js";
import { decayCognition, type Emotion, type Satisfaction } from "../domain/cognition-state.js";
import { settleCommitments, type CommitmentEvidence, type SettledCommitment } from "../domain/commitments.js";
import { nextTemperatureAt } from "../domain/global-world.js";
import { createIntention, markStepStarted, settleStep, stepId, type Intention } from "../domain/intention.js";
import { spaceOf, withRelations, type LocalWorld } from "../domain/local-world.js";
import { advanceExecution, beginExecution, interruptOperation, startOperation, type ExecutionState, type OperationEvent } from "../domain/operation-execution.js";
import { perceive } from "../domain/perception.js";
import { generateGoals, plan, predictStepOutcome } from "../domain/planner.js";
import { openLearning, type ExperienceEvaluation, type LearningState } from "../domain/experience-learning.js";
import { initialPrediction, metrics, predict, type CognitionInput } from "../domain/planning-model.js";
import { valuationWeights } from "../domain/cognition-state.js";
import { subjectiveState } from "../domain/subjective-state.js";
import { daySeconds, raunaDate, worldTime, type WorldTime } from "../domain/time.js";
import { energyCritical, fatigueCritical } from "../domain/world-laws.js";
import { climateSource, runtimeSeed, type RuntimeConfig } from "./runtime-config.js";
import { closeMemoryDay, finishSkillTrace, openMemory, recalledSkills, startSkillTrace, type RuntimeMemoryState } from "./runtime-memory.js";
import { learnBoundary } from "./runtime-learning.js";
import { scheduledCommitments, scheduledOperation, provideScheduledMeal, applyScheduledWear } from "./scheduled-life.js";

export interface RuntimeActivity {
  id?: string;
  at: WorldTime;
  type: "action" | "perception" | "decision" | "experience" | "summary";
  kind: string;
  payload: Record<string, unknown>;
  details?: OperationEvent | PerceptionRecord | ExperienceEvaluation;
  fingerprint?: string;
}

export interface RuntimeSupply {
  entityId: string;
  at: WorldTime;
  servings: number;
}

export interface ConversationBoundary {
  urgent: boolean;
  scheduleChanged: boolean;
}

export interface RuntimeState {
  // The persisted same-time ordinal is needed when a conversation splits
  // one natural boundary into several commits.
  activityBase: { at: WorldTime; sequence: number; decisions: number };
  conversationBoundary: ConversationBoundary | null;
  scheduledWear?: string;
  execution: ExecutionState;
  belief: BeliefState;
  intention: Intention | null;
  preferences: Readonly<Record<string, number>>;
  emotions: Emotion;
  satisfaction: Satisfaction;
  learning: LearningState;
  memory: RuntimeMemoryState;
  commitments: readonly SettledCommitment[];
  evidence: readonly CommitmentEvidence[];
  retryAt: WorldTime | null;
  replanPending: boolean;
  scheduleGoals: readonly string[];
  activities: readonly RuntimeActivity[];
  supplies: readonly RuntimeSupply[];
}

export const runtimeBudget = { events: 128, milliseconds: 100 } as const;

const minuteAfter = (at: WorldTime) => worldTime((Math.floor(at / 60) + 1) * 60);
const dayStart = (at: WorldTime) => Math.floor(at / daySeconds) * daySeconds;

function nextReplenishment(at: WorldTime, config: RuntimeConfig): WorldTime {
  const today = dayStart(at) + config.replenishAt;
  return worldTime(today > at ? today : today + daySeconds);
}

function commitmentsForDay(state: RuntimeState, config: RuntimeConfig): RuntimeState {
  const day = dayStart(state.execution.at);
  const weekday = raunaDate(worldTime(day)).weekday;
  const added: SettledCommitment[] = config.dailyPlan ? scheduledCommitments(state.execution.at, config.dailyPlan) : config.schedule
    .filter(item => item.kind !== "school" || weekday <= 5)
    .map(item => ({
      id: `day-${day / daySeconds}:${item.kind}`, startsAt: worldTime(day + item.startsAt),
      endsAt: worldTime(day + item.endsAt), purpose: item.kind, locationId: item.space,
      importance: 1, status: "pending",
    }));
  return { ...state, commitments: [...state.commitments, ...added.filter(item =>
    !state.commitments.some(existing => existing.id === item.id))] };
}

function replenish(state: RuntimeState, at: WorldTime, config: RuntimeConfig): RuntimeState {
  let local: LocalWorld = state.execution.local;
  const supplies = [...state.supplies];
  for (const resource of config.resources) {
    const id = `${resource.id}_day_${dayStart(at) / daySeconds}`;
    if (Object.hasOwn(local.entities, id)) continue;
    // A stock-target fixture refills only missing portions. Existing edible
    // resources still belong to the world, including portions being held.
    const existing = resource.stockTarget === undefined ? 0 :
      Object.entries(local.components.nutrition)
        .filter(([entityId]) => entityId === resource.id || entityId.startsWith(resource.id + "_day_"))
        .reduce((sum, [, nutrition]) => sum + nutrition.servings, 0);
    const quantity = resource.stockTarget === undefined ? resource.nutrition.servings : Math.max(0, resource.stockTarget - existing);
    if (quantity === 0) continue;
    const ratio = quantity / resource.nutrition.servings;
    local = withRelations({
      ...local, entities: { ...local.entities, [id]: { ...resource.entity, id, exists: true } },
      components: {
        ...local.components,
        physical: { ...local.components.physical, [id]: { ...resource.physical, massG: resource.physical.massG * ratio, volumeCm3: resource.physical.volumeCm3 * ratio } },
        nutrition: { ...local.components.nutrition, [id]: { ...resource.nutrition, servings: quantity } },
        appearance: resource.appearance ? { ...local.components.appearance, [id]: { ...resource.appearance } } : local.components.appearance,
      },
    }, [...local.relations, { group: "spatial", subject: id, predicate: "on", object: resource.destination }]);
    supplies.push({ entityId: id, at, servings: quantity });
  }
  return { ...state, execution: { ...state.execution, local }, supplies };
}

function appendAction(state: RuntimeState, event: OperationEvent, intention: Intention, startedAt: WorldTime): RuntimeState {
  const status = event.status === "failed" && event.reason === "interrupted" ? "interrupted" : event.status;
  const targetId = "targetId" in event.operation ? event.operation.targetId : undefined;
  const label = state.belief.facts.find(fact => fact.subjectId === targetId && fact.predicate === "label")?.value;
  return { ...state, activities: [...state.activities, {
    at: event.at, type: "action", kind: event.operation.kind, details: event,
    payload: {
      type: "action", kind: event.operation.kind, operationId: event.id, intentionId: intention.id,
      step: intention.currentStep, status, operation: event.operation, startedAt,
      ...(event.status !== "started" ? { endedAt: event.at } : {}),
      ...(event.status === "failed" ? { reason: event.reason } : {}),
      ...(targetId ? { targetLabel: typeof label === "string" ? label : targetId } : {}),
      locationId: spaceOf(state.execution.local, state.belief.agentId),
    },
  }] };
}

function sample(state: RuntimeState, completion?: OperationEvent): RuntimeState {
  const asleep = sleeping(state) || completion?.operation.kind === "rest" && sleepPeriod(state);
  const belief = perceive(state.execution, state.belief, { asleep, completion });
  const activities = belief.activities.slice(state.belief.activities.length).map((record): RuntimeActivity => ({
    at: record.fact.observedAt, type: "perception", kind: record.kind, details: record,
    payload: {
      type: "perception", kind: record.kind, fact: record.fact, subjectLabel: record.subjectLabel,
      ...(record.causeOperationId ? { causeOperationId: record.causeOperationId } : {}),
    },
  }));
  return { ...state, belief, activities: [...state.activities, ...activities] };
}

function cognitionInput(state: RuntimeState, config: RuntimeConfig): CognitionInput {
  return {
    subjective: subjectiveState(state.belief, { ...config.prior, preferences: state.preferences }, state.execution.at),
    personality: config.personality, abilities: config.abilities, emotions: state.emotions,
    satisfaction: state.satisfaction, commitments: state.commitments, skills: recalledSkills(state),
  };
}

function requiredSchedules(input: CognitionInput): string[] {
  const initial = initialPrediction(input);
  if (!initial) return [];
  const values = metrics(input, initial).values;
  return generateGoals(input, initial, values, valuationWeights(values, input.personality, input.emotions, false))
    .filter(goal => goal.required === "schedule" && goal.commitmentId).map(goal => goal.commitmentId!).sort();
}

function sleepPeriod(state: RuntimeState): boolean {
  const room = spaceOf(state.execution.local, state.belief.agentId);
  const at = state.execution.at;
  return state.commitments.some(item => item.purpose === "sleep" && item.locationId === room &&
    item.startsAt <= at && at < item.endsAt && item.status === "active");
}

function sleeping(state: RuntimeState): boolean {
  return state.execution.running?.operation.kind === "rest" && sleepPeriod(state);
}

function extendRest(state: RuntimeState, end: WorldTime): readonly CommitmentEvidence[] {
  if (!sleeping(state) || end <= state.execution.at) return state.evidence;
  const start = state.execution.at;
  const locationId = spaceOf(state.execution.local, state.belief.agentId);
  const previous = state.evidence.at(-1);
  if (previous?.kind === "rest" && previous.endedAt === start && previous.locationId === locationId) {
    return [...state.evidence.slice(0, -1), { ...previous, endedAt: end }];
  }
  return [...state.evidence, { kind: "rest", startedAt: start, endedAt: end, locationId }];
}

function settleOperation(state: RuntimeState, event: OperationEvent, startedAt: WorldTime): RuntimeState {
  if (!state.intention) throw new Error("Operation has no intention");
  const intention = settleStep(state.intention, event);
  let next = appendAction(state, event, state.intention, startedAt);
  if (event.status === "completed" && event.operation.kind === "move") {
    const locationId = event.operation.destinationId;
    if (state.commitments.some(item => item.locationId === locationId && event.at >= item.startsAt && event.at < item.endsAt)) {
      next = { ...next, evidence: [...next.evidence, { kind: "arrival", at: event.at, locationId }] };
    }
  }
  return { ...next, intention, retryAt: event.status === "failed" ? minuteAfter(event.at) : null };
}

function scheduleAt(state: RuntimeState): RuntimeState {
  const at = state.execution.at;
  const commitments = settleCommitments(state.commitments, at, state.evidence);
  const evidence = state.evidence.filter(event => commitments.some(item => item.status === "active" &&
    (event.kind === "rest" ? event.endedAt > item.startsAt && event.startedAt < item.endsAt :
      event.at >= item.startsAt && event.at < item.endsAt)));
  return { ...state, commitments, evidence };
}

function observeAttendance(state: RuntimeState): RuntimeState {
  const at = state.execution.at;
  const location = state.belief.facts.find(fact => fact.subjectId === state.belief.agentId &&
    fact.predicate === "location" && fact.source === "perception" && fact.observedAt === at);
  if (typeof location?.value !== "string" || !location.value.startsWith("space:")) return state;
  const locationId = location.value.slice(6);
  if (!state.commitments.some(item => item.startsAt === at && item.locationId === locationId && item.status === "active")) return state;
  return { ...state, evidence: [...state.evidence, { kind: "observation", at, locationId }] };
}

function startScheduled(state: RuntimeState, config: RuntimeConfig): RuntimeState {
  if (state.execution.running) return state;
  const at = state.execution.at;
  if (state.retryAt !== null && at < state.retryAt) return state;
  const operation = scheduledOperation(state, config);
  const ordinal = (state.activityBase.at === at ? state.activityBase.decisions : 0) +
    state.activities.filter(activity => activity.at === at && activity.type === "decision" && activity.kind === "select").length;
  const id = `intention:${at}${ordinal ? `:${ordinal}` : ""}`;
  const intention: Intention = { id, goal: null, plan: [operation], currentStep: 0, startedAt: at,
    stepStartedAt: null, stepEndsAt: null, status: "running", expectedOutcome: null, selection: "complete" };
  const expected = predictStepOutcome(cognitionInput(state, config), operation);
  const execution = startOperation(state.execution, stepId(intention), operation);
  const event = execution.operationHistory.at(-1);
  if (!event) throw new Error("Scheduled operation did not start");
  const first = state.activities.length;
  const next = { ...state, execution, intention, retryAt: null, replanPending: false,
    activities: [...state.activities, { at, type: "decision" as const, kind: "select",
      payload: { type: "decision", kind: "select", intentionId: id, goal: null, operations: [operation], score: 0, reason: "schedule" } }] };
  if (execution.running) return { ...appendAction(next, event, intention, at), intention: markStepStarted(intention, execution.running, expected) };
  return learnBoundary(settleOperation(next, event, at), first, expected, config.sensoryRewards);
}

function decideAndStart(state: RuntimeState, config: RuntimeConfig, urgent: boolean, scheduleChanged: boolean): RuntimeState {
  if (config.dailyPlan) return startScheduled(state, config);
  const at = state.execution.at;
  let input = cognitionInput(state, config);
  const required = requiredSchedules(input);
  const preparationChanged = required.some(id => !state.scheduleGoals.includes(id));
  const conflict = required.length > 0 && !required.includes(state.intention?.goal?.commitmentId ?? "");
  const goal = state.intention?.goal;
  const goalEnded = goal?.commitmentId && state.commitments.some(item => item.id === goal.commitmentId &&
    (item.status === "completed" || item.status === "missed" || item.status === "cancelled"));
  const safetyConflict = urgent &&
    (energyCritical(input.subjective.ownBody.energy ?? 1) && goal?.dimension !== "nutrition" ||
      fatigueCritical(input.subjective.ownBody.fatigue ?? 0) && goal?.dimension !== "rest");
  state = { ...state, scheduleGoals: required, replanPending: state.replanPending || scheduleChanged };
  const force = Boolean(goalEnded || safetyConflict || (preparationChanged || scheduleChanged) && conflict);
  if (state.execution.running && !force) return state;
  if (state.execution.running && state.intention) {
    const running = state.execution.running;
    const intention = state.intention;
    const firstActivity = state.activities.length;
    const execution = interruptOperation(state.execution);
    state = appendAction({ ...state, execution }, execution.operationHistory.at(-1)!, intention, running.startedAt);
    state = learnBoundary(state, firstActivity, intention.stepExpectedOutcome ?? null, config.sensoryRewards);
    state = { ...state, intention: { ...intention, status: "suspended", stepStartedAt: null, stepEndsAt: null, stepExpectedOutcome: null }, retryAt: null,
      activities: [...state.activities, { at, type: "decision", kind: "interrupt", payload: {
        type: "decision", kind: "interrupt", intentionId: intention.id, goal: intention.goal, operations: intention.plan,
        score: 0, reason: safetyConflict ? "safety" : "schedule",
      } }] };
    state = finishSkillTrace(state, false);
    input = cognitionInput(state, config);
  }
  if (state.retryAt !== null && at < state.retryAt && !force) return state;
  const nextOp = state.intention?.status === "running" ? state.intention.plan[state.intention.currentStep] : undefined;
  const predicted = nextOp && initialPrediction(input);
  const validStep = nextOp && predicted && predict(input, predicted, nextOp);
  if (!validStep || force || state.replanPending) {
    const decision = plan(input);
    // At most one decision per meaningful boundary. Failed starts wait until
    // the next fixed minute instead of issuing another ID at the same time.
    const ordinal = (state.activityBase.at === at ? state.activityBase.decisions : 0) +
      state.activities.filter(activity => activity.at === at && activity.type === "decision" && activity.kind === "select").length;
    const intention = createIntention(`intention:${at}${ordinal ? `:${ordinal}` : ""}`, at, decision);
    state = { ...state, intention, retryAt: null, replanPending: false, activities: [...state.activities, {
      at, type: "decision", kind: "select",
      payload: {
        type: "decision", kind: "select", intentionId: intention.id, goal: intention.goal,
        operations: intention.plan, score: decision.selected.status === "wait" ? 0 : decision.selected.score,
        reason: decision.reason,
      },
    }] };
    state = startSkillTrace(state, intention);
  }
  const intention = state.intention;
  if (!intention || intention.status !== "running") return state;
  const firstActivity = state.activities.length;
  const expected = predictStepOutcome(input, intention.plan[intention.currentStep]);
  const execution = startOperation(state.execution, stepId(intention), intention.plan[intention.currentStep]);
  const event = execution.operationHistory.at(-1);
  if (execution === state.execution || !event) throw new Error("Intention start did not produce an event");
  state = { ...state, execution };
  if (execution.running) {
    return { ...appendAction(state, event, intention, at), intention: markStepStarted(intention, execution.running, expected), retryAt: null };
  }
  return finishSkillTrace(learnBoundary(settleOperation(state, event, at), firstActivity, expected, config.sensoryRewards), false);
}

export function initializeRuntime(dayOffset = 0, seed = runtimeSeed()): { config: RuntimeConfig; state: RuntimeState } {
  if (!Number.isSafeInteger(dayOffset) || dayOffset < 0 || dayOffset % daySeconds !== 0) throw new Error("Invalid seed day");
  const { config, emotions, satisfaction } = seed;
  const initialRegion = seed.world.region;
  const region = { ...initialRegion, occurredAt: worldTime(initialRegion.occurredAt + dayOffset),
    nextWeatherAt: initialRegion.nextWeatherAt === null ? null : worldTime(initialRegion.nextWeatherAt + dayOffset) };
  const world = { ...seed.world, at: worldTime(seed.world.at + dayOffset), region, regionHistory: [region] };
  const belief = { ...seed.belief, facts: seed.belief.facts.map(fact => ({ ...fact, observedAt: worldTime(fact.observedAt + dayOffset) })) };
  let state: RuntimeState = {
    execution: beginExecution(world), belief, intention: null, emotions, satisfaction,
    activityBase: { at: world.at, sequence: 0, decisions: 0 }, conversationBoundary: null,
    learning: openLearning(belief.facts),
    memory: { ...openMemory(), pending: Object.fromEntries((seed.memories ?? []).map(memory => [memory.id, memory])) },
    preferences: config.prior.preferences, commitments: [], evidence: [], retryAt: null, replanPending: false, scheduleGoals: [], activities: [],
    supplies: config.resources.map(resource => ({ entityId: resource.id, at: world.at, servings: resource.nutrition.servings })),
  };
  state = applyScheduledWear(scheduleAt(commitmentsForDay(state, config)), config);
  state = observeAttendance(sample(state));
  state = learnBoundary(state, 0, null, config.sensoryRewards);
  return { config, state: decideAndStart(state, config, false, false) };
}

function nextBoundary(state: RuntimeState, config: RuntimeConfig): WorldTime {
  const clock = state.execution.at;
  const schedule = state.commitments.flatMap(item =>
    item.status === "pending" || item.status === "active" ? [item.startsAt, item.endsAt] : []).filter(at => at > clock);
  return worldTime(Math.min(
    minuteAfter(clock), nextTemperatureAt(clock, config.climate), state.execution.region.nextWeatherAt ?? Infinity,
    state.execution.running?.endsAt ?? Infinity, dayStart(clock) + daySeconds,
    nextReplenishment(clock, config), ...schedule,
  ));
}

export function advanceRuntime(
  initial: RuntimeState, config: RuntimeConfig, target: WorldTime,
  options: { maxEvents?: number; shouldYield?: () => boolean; conversationAt?: WorldTime } = {},
) {
  if (initial.conversationBoundary) throw new Error("Conversation barrier must be settled before advancing");
  const conversationAt = options.conversationAt;
  if (conversationAt !== undefined && (conversationAt < initial.execution.at || conversationAt > target)) throw new Error("Invalid conversation boundary");
  if (conversationAt === initial.execution.at) {
    // The natural phases at a previously settled cursor have already run.
    return { state: { ...initial, conversationBoundary: { urgent: false, scheduleChanged: false } }, processedEvents: 0, caughtUp: target === initial.execution.at };
  }
  let state = initial;
  let processedEvents = 0;
  while (state.execution.at < target) {
    if (processedEvents >= (options.maxEvents ?? runtimeBudget.events) ||
        processedEvents > 0 && options.shouldYield?.()) break;
    const previousAt = state.execution.at;
    const genuine = nextBoundary(state, config);
    const end = worldTime(Math.min(genuine, target, conversationAt ?? Infinity));
    const conversationDue = end === conversationAt;
    const previousBody = subjectiveState(state.belief, config.prior, previousAt).ownBody;
    const previousRunning = state.execution.running;
    const expected = state.intention?.stepExpectedOutcome ?? null;
    const firstActivity = state.activities.length;
    const evidence = extendRest(state, end);
    const execution = advanceExecution(state.execution, end, config.climate, climateSource);
    state = { ...state, execution, evidence, ...decayCognition(state.emotions, state.satisfaction, end - previousAt) };
    if (end !== genuine && !conversationDue) break;

    // Global and Local interval effects and previous operation completion have
    // happened above. Schedule/external changes precede perception and decision.
    if (end % daySeconds === 0) state = closeMemoryDay(state);
    let completion: OperationEvent | undefined;
    if (previousRunning && !execution.running) {
      completion = execution.operationHistory.at(-1);
      if (!completion) throw new Error("Missing operation completion");
      state = settleOperation(state, completion, previousRunning.startedAt);
    }
    if (end % daySeconds === 0) state = commitmentsForDay(state, config);
    state = provideScheduledMeal(state, config);
    if (end === nextReplenishment(previousAt, config)) {
      state = replenish(state, end, config);
    }
    const beforeSchedule = state.commitments;
    state = applyScheduledWear(scheduleAt(state), config);
    const changed = state.commitments.some((item, index) => beforeSchedule[index]?.status !== item.status);
    state = observeAttendance(sample(state, completion));
    state = learnBoundary(state, firstActivity, expected, config.sensoryRewards);
    if (state.intention?.status === "completed" && state.memory.trace) {
      const goal = state.intention.goal;
      const input = cognitionInput(state, config);
      const actual = initialPrediction(input);
      const condition = goal?.condition;
      const achieved = !!condition && !!actual && (condition.kind === "fact"
        ? actual.facts[condition.subjectId]?.[condition.predicate]?.value === condition.value
        : metrics(input, actual).values[condition.key] >= condition.atLeast - 1e-9);
      state = finishSkillTrace(state, achieved);
    } else if (state.intention?.status === "failed") {
      state = finishSkillTrace(state, false);
    }
    const body = subjectiveState(state.belief, config.prior, end).ownBody;
    const urgent = energyCritical(body.energy ?? 1) && !energyCritical(previousBody.energy ?? 1) ||
      fatigueCritical(body.fatigue ?? 0) && !fatigueCritical(previousBody.fatigue ?? 0);
    processedEvents++;
    if (conversationDue) {
      state = { ...state, conversationBoundary: { urgent, scheduleChanged: changed } };
      break;
    }
    state = decideAndStart(state, config, urgent, changed);
  }
  return { state, processedEvents, caughtUp: state.execution.at >= target };
}

export function resumeConversationBoundary(state: RuntimeState, config: RuntimeConfig): RuntimeState {
  const boundary = state.conversationBoundary;
  if (!boundary) throw new Error("No conversation boundary to settle");
  return decideAndStart({ ...state, conversationBoundary: null }, config, boundary.urgent, boundary.scheduleChanged);
}
