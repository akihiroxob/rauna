import { breakfastSeed } from "../config/breakfast-seed.js";
import { abilities, emotions, personality, satisfaction } from "../config/cognition-seed.js";
import { decayCognition, type Commitment } from "../domain/cognition-state.js";
import { settleCommitments, type CommitmentEvidence } from "../domain/commitments.js";
import { createIntention, markStepStarted, settleStep, stepId } from "../domain/intention.js";
import { beginExecution, startOperation } from "../domain/operation-execution.js";
import { plan } from "../domain/planner.js";
import { subjectiveState } from "../domain/subjective-state.js";
import { worldTime, type WorldTime } from "../domain/time.js";
import { advanceWorldPhysics } from "../domain/world-physics.js";
import { breakfastClimate, breakfastPrior, openBreakfastBelief, openBreakfastWorld } from "./breakfast-world.js";
import { advancePerceivedExecution, beginPerceivedExecution } from "./perceived-execution.js";

export type PlanningScenario = "breakfast" | "water" | "rest" | "school";
const school = breakfastSeed.scenarios.longRun.dailySchedule[0];
const source = { kind: "fixture", events: breakfastSeed.scenarios.breakfast.weatherEvents } as const;
const actorId = breakfastSeed.world.milna.id;
const schoolDistanceM = 120;

export function planningStart(scenario: PlanningScenario): WorldTime {
  return scenario === "school" ? worldTime(school.startsAt - 60 -
    Math.ceil((breakfastSeed.world.milna.initialBelief.knownRoute.distanceM + schoolDistanceM) / abilities.speedMps)) : breakfastSeed.startsAt;
}

// One autonomous decision followed by execution of the selected intention. The
// recurring Runtime will own subsequent decisions, schedule events and commits.
export function previewPlanning(scenario: PlanningScenario, target: WorldTime) {
  const start = planningStart(scenario);
  const food = scenario === "water" ? "water" : "breakfast";
  let world = advanceWorldPhysics(openBreakfastWorld(source, food), start, breakfastClimate, source);
  let prior = breakfastPrior;
  const commitments: Commitment[] = [];
  if (scenario === "school") {
    // Explicit test route, absent from the original breakfast fixture.
    const routes = [{ from: "kitchen", to: "school", distanceM: schoolDistanceM }, { from: "school", to: "kitchen", distanceM: schoolDistanceM }];
    world = { ...world, local: { ...world.local,
      connections: [...world.local.connections, ...routes.map(route => ({ ...route, traversable: true }))],
    } };
    prior = { ...prior, knownConnections: [...prior.knownConnections,
      ...routes.map(route => ({ ...route, traversable: true, confidence: 0.8, sourceRef: "school-planner-fixture" }))] };
    commitments.push({
      id: "day-0:school", startsAt: school.startsAt, endsAt: school.endsAt, locationId: school.space,
      purpose: "school", importance: 1, status: "pending",
    });
  }
  if (scenario === "water" || scenario === "rest") {
    const body = world.local.components.body[actorId];
    world = { ...world, local: { ...world.local, components: { ...world.local.components, body: {
      ...world.local.components.body, [actorId]: {
        ...body, energy: 0.8,
        ...(scenario === "water" ? { hydration: 0.2 } : { fatigue: 0.95 }),
      },
    } } } };
  }
  let state = beginPerceivedExecution(beginExecution(world), openBreakfastBelief(food));
  const before = subjectiveState(state.belief, prior, state.execution.at);
  const decision = plan({ subjective: before, personality, emotions, satisfaction, abilities, commitments });
  let intention = createIntention(`preview:${scenario}:${start}`, start, decision);
  while (intention.status === "running") {
    const execution = startOperation(state.execution, stepId(intention), intention.plan[intention.currentStep]);
    state = { ...state, execution };
    if (!execution.running) {
      const failed = execution.operationHistory.at(-1);
      if (failed) intention = settleStep(intention, failed);
      break;
    }
    intention = markStepStarted(intention, execution.running);
    state = advancePerceivedExecution(state, target, breakfastClimate, source);
    if (state.execution.running) break;
    const event = state.execution.operationHistory.at(-1);
    if (!event) break;
    intention = settleStep(intention, event);
  }

  const evidence: CommitmentEvidence[] = state.execution.operationHistory.flatMap(event =>
    event.status === "completed" && event.operation.kind === "move"
      ? [{ kind: "arrival" as const, at: event.at, locationId: event.operation.destinationId }] : []);
  const at = state.execution.at;
  return {
    requestedAt: target, at, decision, intention,
    subjective: subjectiveState(state.belief, prior, at),
    cognition: decayCognition(emotions, satisfaction, at - start),
    operations: state.execution.operationHistory,
    commitments: settleCommitments(commitments, at, evidence),
  };
}
