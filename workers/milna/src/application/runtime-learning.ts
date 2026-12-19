import {
  applyExperience, evaluateObservation, evaluateOperation, registerObservations,
  type ExperienceEvaluation, type ObservedEvidence, type SensoryRewards,
} from "../domain/experience-learning.js";
import type { OperationEvent } from "../domain/operation-execution.js";
import type { ExpectedOutcome } from "../domain/planner.js";
import { worldTime } from "../domain/time.js";
import { encodeExperience } from "./runtime-memory.js";
import type { RuntimeActivity, RuntimeState } from "./simulation-runtime.js";

// Raw Activity IDs predate the learning migration. They are already stable
// across checkpoints and persisted as agent:time:sequence. New experiences use
// SHA-256 over their causal tuple and retain these real Activity references.
export function activityId(state: RuntimeState, index: number): string {
  const activity = state.activities[index];
  if (activity.id) return activity.id;
  let sequence = 0;
  for (let i = index - 1; i >= 0 && state.activities[i].at === activity.at; i--) sequence++;
  if (state.activityBase.at === activity.at) sequence += state.activityBase.sequence;
  return `${state.belief.agentId}:${activity.at}:${sequence}`;
}

function linked(event: OperationEvent, evidence: ObservedEvidence): boolean {
  if (evidence.record.causeOperationId === event.id) return true;
  const op = event.operation;
  const fact = evidence.record.fact;
  // The arrival/room-observation result includes the newly seen surroundings.
  // These observations must not receive a second independent learning update.
  if (event.status === "completed" && op.kind === "move") return fact.locationId === op.destinationId;
  if (event.status === "completed" && op.kind === "observe" && op.targetId === fact.locationId) return true;
  // If an item cannot be found, its observed absence can explain the failure.
  // The raw validator reason is not a new percept about a hidden object.
  return event.status === "failed" && "targetId" in op &&
    fact.subjectId === op.targetId && evidence.record.kind === "absence";
}

function apply(state: RuntimeState, evaluation: ExperienceEvaluation, perceptions: readonly ObservedEvidence[], event?: OperationEvent, action?: RuntimeActivity): RuntimeState {
  const next = applyExperience(state, evaluation);
  if (next === state) return state;
  const experience = evaluation.experience;
  const activity: RuntimeActivity = {
    id: experience.id, at: experience.endedAt, type: "experience", kind: evaluation.kind,
    payload: { type: "experience", kind: evaluation.kind, experience },
    details: evaluation, fingerprint: next.learning.newReceipts[experience.id],
  };
  return encodeExperience({ ...next, activities: [...next.activities, activity] }, evaluation, perceptions, event, action);
}

// Run once after the actual operation and perception phases and before another
// decision. An operation that fails to start or is interrupted later in the
// boundary has its own terminal action and experience.
export function learnBoundary(
  initial: RuntimeState, firstActivity: number, expected: ExpectedOutcome | null, rewards: SensoryRewards,
): RuntimeState {
  const activities = initial.activities.slice(firstActivity).map((activity, offset) => ({
    activity, id: activityId(initial, firstActivity + offset),
  }));
  const percepts = activities.flatMap(({ activity, id }) => activity.type === "perception" &&
    activity.details && "agentId" in activity.details && "fact" in activity.details
    ? [{ activityId: id, record: activity.details }] : []);
  const registered = registerObservations(initial.learning, percepts);
  let state = { ...initial, learning: registered.learning };
  const terminal = activities.find(({ activity }) =>
    activity.type === "action" && activity.details && "operation" in activity.details && activity.details.status !== "started");
  const event = terminal?.activity.details;
  const included = new Set<string>();
  if (terminal && event && "operation" in event) {
    const observed = registered.observed.filter(evidence => linked(event, evidence));
    for (const evidence of observed) included.add(evidence.activityId);
    const startedAt = terminal.activity.payload.startedAt;
    if (typeof startedAt !== "number") throw new Error("Missing operation start time");
    state = apply(state, evaluateOperation(state.belief.agentId, event, worldTime(startedAt), terminal.id,
      observed, expected, rewards), observed, event, terminal.activity);
  }
  for (const evidence of registered.observed) {
    if (included.has(evidence.activityId)) continue;
    const evaluation = evaluateObservation(evidence, rewards);
    if (evaluation) state = apply(state, evaluation, [evidence]);
  }
  return state;
}
