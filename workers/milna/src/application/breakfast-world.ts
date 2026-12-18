import { breakfastSeed } from "../config/breakfast-seed.js";
import { nextWeatherAt, validateWeatherSource, type RegionState, type WeatherSource } from "../domain/global-world.js";
import { withRelations, type Entity, type LocalWorld } from "../domain/local-world.js";
import { advanceExecution, beginExecution, startOperation } from "../domain/operation-execution.js";
import type { Operation } from "../domain/operations.js";
import type { WorldTime } from "../domain/time.js";
import { advanceWorldPhysics, type WorldPhysics } from "../domain/world-physics.js";

const { startsAt, rngSeed, world } = breakfastSeed;
const { region: definition, spaces, connections, desk, apple, milna } = world;
const water = breakfastSeed.scenarios.longRun.dailyWater;
export const breakfastClimate = definition.climate;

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
    { id: desk.id, kind: "furniture", exists: true },
    { id: apple.id, kind: "food", exists: true },
    { id: milna.id, kind: "person", exists: true },
  ];
  if (scenario === "water") entities.push({ id: water.id, kind: "drink", exists: true });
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

export function previewBreakfastOperations(target: WorldTime, scenario: "breakfast" | "water" = "breakfast") {
  const source: WeatherSource = { kind: "fixture", events: breakfastSeed.scenarios.breakfast.weatherEvents };
  const food = scenario === "water" ? water : apple;
  const plan: readonly Operation[] = [
    { kind: "move", actorId: milna.id, destinationId: desk.space },
    { kind: "grasp", actorId: milna.id, targetId: food.id },
    { kind: "consume", actorId: milna.id, targetId: food.id, amount: 1 },
  ];
  let state = beginExecution(openBreakfastWorld(source, scenario));
  // This is the selected test intention in rev.3 §12.1. Actual selection will be done by Planner.
  for (const [index, operation] of plan.entries()) {
    state = startOperation(state, `${scenario}:${index}`, operation);
    if (!state.running) break;
    state = advanceExecution(state, target, breakfastClimate, source);
    if (state.running || state.operationHistory.at(-1)?.status !== "completed") return state;
  }
  return advanceExecution(state, target, breakfastClimate, source);
}
