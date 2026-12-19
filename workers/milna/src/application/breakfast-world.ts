import { breakfastSeed } from "../config/breakfast-seed.js";
import { knownKinds } from "../config/cognition-seed.js";
import { openBelief } from "../domain/belief.js";
import { nextWeatherAt, validateWeatherSource, type RegionState, type WeatherSource } from "../domain/global-world.js";
import { withRelations, type Entity, type LocalWorld } from "../domain/local-world.js";
import { beginExecution, startOperation } from "../domain/operation-execution.js";
import type { Operation } from "../domain/operations.js";
import type { WorldTime } from "../domain/time.js";
import { advanceWorldPhysics, type WorldPhysics } from "../domain/world-physics.js";
import { subjectiveState, type PriorKnowledge } from "../domain/subjective-state.js";
import { advancePerceivedExecution, beginPerceivedExecution } from "./perceived-execution.js";

const { startsAt, rngSeed, world } = breakfastSeed;
const { region: definition, spaces, connections, desk, apple, milna } = world;
const water = breakfastSeed.scenarios.longRun.dailyWater;
export const breakfastClimate = definition.climate;
const known = milna.initialBelief;
const seedRef = breakfastSeed.id;
export const breakfastPrior: PriorKnowledge = {
  knownKinds,
  knownConnections: [
    { ...known.knownRoute, confidence: 0.8, sourceRef: seedRef },
    { from: known.knownRoute.to, to: known.knownRoute.from, distanceM: known.knownRoute.distanceM,
      confidence: 0.8, sourceRef: seedRef },
  ],
  preferences: { ...milna.preferences },
};

export function openBreakfastBelief(scenario: "breakfast" | "water" = "breakfast") {
  // The seed recalls a previous sighting; it is not a new observation of the kitchen.
  return openBelief(milna.id, [{
    subjectId: known.lastSeen.entity, predicate: "location", value: `on:${known.lastSeen.on}`,
    observedAt: startsAt, confidence: 0.8, source: "memory", sourceRef: seedRef,
  }, {
    subjectId: known.lastSeen.entity, predicate: "kind", value: known.expectedTaste.kind,
    observedAt: startsAt, confidence: 0.8, source: "memory", sourceRef: seedRef,
  }, {
    subjectId: known.lastSeen.entity, predicate: "existence", value: true,
    observedAt: startsAt, confidence: 0.8, source: "memory", sourceRef: seedRef,
  }, {
    subjectId: known.lastSeen.on, predicate: "location", value: `space:${desk.space}`,
    observedAt: startsAt, confidence: 0.8, source: "memory", sourceRef: seedRef,
  }, {
    subjectId: known.lastSeen.on, predicate: "kind", value: "desk",
    observedAt: startsAt, confidence: 0.8, source: "memory", sourceRef: seedRef,
  }, ...(scenario === "water" ? [{
    subjectId: water.id, predicate: "location", value: `on:${water.on}`,
    observedAt: startsAt, confidence: 0.8, source: "memory" as const, sourceRef: seedRef,
  }, {
    subjectId: water.id, predicate: "kind", value: "water",
    observedAt: startsAt, confidence: 0.8, source: "memory" as const, sourceRef: seedRef,
  }] : [])]);
}

export function openBreakfastWorld(source: WeatherSource, scenario: "breakfast" | "water" = "breakfast"): WorldPhysics {
  validateWeatherSource(source, startsAt);
  const region: RegionState = {
    regionId: definition.id,
    occurredAt: startsAt,
    weather: definition.initialWeather,
    temperatureC: definition.initialTemperatureC,
    magicDensity: breakfastClimate.magicDensity,
    nextWeatherAt: nextWeatherAt(startsAt, breakfastClimate, source),
  };
  const entities: Entity[] = [
    { id: desk.id, kind: "desk", exists: true, label: "机" },
    { id: apple.id, kind: "apple", exists: true, label: "リンゴ" },
    { id: milna.id, kind: "person", exists: true, label: "ミルナ" },
  ];
  if (scenario === "water") entities.push({ id: water.id, kind: "water", exists: true, label: "水" });
  const local: LocalWorld = {
    spaces: Object.fromEntries(spaces.map(space => [space.id, { ...space }])),
    connections: connections.map(connection => ({ ...connection, traversable: true })),
    entities: Object.fromEntries(entities.map(entity => [entity.id, entity])),
    relations: [],
    environments: Object.fromEntries(spaces.map(space => [space.id, { temperatureC: region.temperatureC, wetness: 0 }])),
    knowledgeSources: {},
    components: {
      physical: {
        [apple.id]: { massG: apple.massG, volumeCm3: apple.volumeCm3, movable: true },
        // Test fixture: three 100 ml portions of water. Replenishment is a later event.
        ...(scenario === "water" ? { [water.id]: { massG: 300, volumeCm3: 300, movable: true } } : {}),
      },
      appearance: { [apple.id]: { color: "red", shape: "sphere", pattern: null } },
      surface: { [desk.id]: { areaCm2: 8000, maxLoadG: 20000 } },
      mobility: { [milna.id]: { speedMps: milna.speedMps } },
      manipulator: { [milna.id]: { capacityCount: 2, maxLoadG: 3000 } },
      container: {},
      information: {},
      body: { [milna.id]: { ...milna.body } },
      nutrition: {
        [apple.id]: { ...apple.nutrition },
        ...(scenario === "water" ? { [water.id]: { ...water.nutrition } } : {}),
      },
      thermal: {},
      biological: {},
    },
  };
  return {
    at: startsAt, rngState: rngSeed, region, regionHistory: [region],
    local: withRelations(local, [
      { group: "spatial", subject: desk.id, predicate: "locatedIn", object: desk.space },
      { group: "spatial", subject: apple.id, predicate: "on", object: apple.on },
      { group: "spatial", subject: milna.id, predicate: "locatedIn", object: milna.space },
      ...(scenario === "water" ? [{ group: "spatial", subject: water.id, predicate: "on", object: water.on } as const] : []),
    ]),
  };
}

export function previewBreakfastWorld(target: WorldTime) {
  const source: WeatherSource = { kind: "fixture", events: breakfastSeed.scenarios.breakfast.weatherEvents };
  return advanceWorldPhysics(openBreakfastWorld(source), target, breakfastClimate, source);
}

function runBreakfast(target: WorldTime, scenario: "breakfast" | "water") {
  const source: WeatherSource = { kind: "fixture", events: breakfastSeed.scenarios.breakfast.weatherEvents };
  const food = scenario === "water" ? water : apple;
  const plan: readonly Operation[] = [
    { kind: "move", actorId: milna.id, destinationId: desk.space },
    { kind: "grasp", actorId: milna.id, targetId: food.id },
    { kind: "consume", actorId: milna.id, targetId: food.id, amount: 1 },
  ];
  let state = beginPerceivedExecution(beginExecution(openBreakfastWorld(source, scenario)), openBreakfastBelief());
  // This is the selected test intention in rev.3 §12.1. Actual selection will be done by Planner.
  for (const [index, operation] of plan.entries()) {
    state = { ...state, execution: startOperation(state.execution, `${scenario}:${index}`, operation) };
    if (!state.execution.running) break;
    state = advancePerceivedExecution(state, target, breakfastClimate, source);
    if (state.execution.running || state.execution.operationHistory.at(-1)?.status !== "completed") return state;
  }
  return advancePerceivedExecution(state, target, breakfastClimate, source);
}

export function previewBreakfastOperations(target: WorldTime, scenario: "breakfast" | "water" = "breakfast") {
  return runBreakfast(target, scenario).execution;
}

export function previewBreakfastSubjective(target: WorldTime, scenario: "breakfast" | "water" = "breakfast") {
  const { execution, belief } = runBreakfast(target, scenario);
  return {
    subjective: subjectiveState(belief, breakfastPrior, execution.at),
    activities: belief.activities,
  };
}
