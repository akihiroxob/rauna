import { breakfastSeed } from "../config/breakfast-seed.js";
import { nextWeatherAt, validateWeatherSource, type RegionState, type WeatherSource } from "../domain/global-world.js";
import { withRelations, type Entity, type LocalWorld } from "../domain/local-world.js";
import type { WorldTime } from "../domain/time.js";
import { advanceWorldPhysics, type WorldPhysics } from "../domain/world-physics.js";

const { startsAt, rngSeed, world } = breakfastSeed;
const { region: definition, spaces, connections, desk, apple, milna } = world;
export const breakfastClimate = definition.climate;

export function openBreakfastWorld(source: WeatherSource): WorldPhysics {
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
  const local: LocalWorld = {
    spaces: Object.fromEntries(spaces.map(space => [space.id, { ...space }])),
    connections: connections.map(connection => ({ ...connection, traversable: true })),
    entities: Object.fromEntries(entities.map(entity => [entity.id, entity])),
    relations: [],
    environments: Object.fromEntries(spaces.map(space => [space.id, { temperatureC: region.temperatureC, wetness: 0 }])),
    components: {
      physical: { [apple.id]: { massG: apple.massG, volumeCm3: apple.volumeCm3, movable: true } },
      surface: { [desk.id]: { areaCm2: 8000, maxLoadG: 20000 } },
      mobility: { [milna.id]: { speedMps: milna.speedMps } },
      body: { [milna.id]: { ...milna.body } },
      nutrition: { [apple.id]: { ...apple.nutrition } },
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
    ]),
  };
}

export function previewBreakfastWorld(target: WorldTime) {
  const source: WeatherSource = { kind: "fixture", events: breakfastSeed.scenarios.breakfast.weatherEvents };
  return advanceWorldPhysics(openBreakfastWorld(source), target, breakfastClimate, source);
}
