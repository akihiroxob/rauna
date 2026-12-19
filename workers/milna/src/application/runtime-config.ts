import { breakfastSeed } from "../config/breakfast-seed.js";
import { abilities, emotions, personality, satisfaction } from "../config/cognition-seed.js";
import { sensoryRewards } from "../config/sensory-rewards.js";
import type { Emotion, Personality, Satisfaction, SelfAbilities } from "../domain/cognition-state.js";
import type { Climate } from "../domain/global-world.js";
import type { SensoryRewards } from "../domain/experience-learning.js";
import type { WorldPhysics } from "../domain/world-physics.js";
import type { BeliefState } from "../domain/belief.js";
import type { LocalWorld } from "../domain/local-world.js";
import type { PriorKnowledge } from "../domain/subjective-state.js";
import { worldTime, type WorldTime } from "../domain/time.js";
import { openBelief } from "../domain/belief.js";
import { mealMenus, type MealMenus } from "../config/meal-menus.js";
import { sharedPlan, type DailyPlan } from "../config/shared-plan.js";
import { earlyMemories } from "../config/early-memories.js";
import type { RuntimeMemory } from "../domain/runtime-memory.js";
import { scheduledMap, scheduledSpeed, placeLabels } from "../config/shared-map.js";
import { breakfastClimate, breakfastPrior, openBreakfastBelief, openBreakfastWorld } from "./breakfast-world.js";

export const previousRuntimeRulesVersion = "milna-runtime-v1";
export const learningRuntimeRulesVersion = "milna-runtime-v2";
export const memoryRuntimeRulesVersion = "milna-runtime-v3";
export const runtimeRulesVersion = "milna-runtime-v4";
export const runtimeWorldId = "milna-runtime-demo";
export const climateSource = { kind: "climate" } as const;

export interface ResourceTemplate {
  id: string;
  destination: string;
  entity: LocalWorld["entities"][string];
  physical: LocalWorld["components"]["physical"][string];
  nutrition: LocalWorld["components"]["nutrition"][string];
  appearance?: LocalWorld["components"]["appearance"][string];
  stockTarget?: number;
}

export interface RuntimeConfig {
  rulesVersion: string;
  climate: Climate;
  prior: PriorKnowledge;
  personality: Personality;
  abilities: SelfAbilities;
  dailyPlan?: DailyPlan;
  placeLabels?: Readonly<Record<string, string>>;
  mealMenus?: MealMenus;
  schedule: readonly { kind: string; space: string; startsAt: WorldTime; endsAt: WorldTime }[];
  replenishAt: WorldTime;
  resources: readonly ResourceTemplate[];
  knowledgeSources: LocalWorld["knowledgeSources"];
  sensoryRewards: SensoryRewards;
}

export interface RuntimeSeed { config: RuntimeConfig; world: WorldPhysics; belief: BeliefState; emotions: Emotion; satisfaction: Satisfaction; memories?: readonly RuntimeMemory[] }

export function runtimeSeed(servings?: Readonly<Record<string, number>>): RuntimeSeed {
  const initial = openBreakfastWorld(climateSource, "water");
  // Optional quantities belong to a test scenario; the breakfast acceptance
  // fixture keeps its original single apple and three portions of water.
  const local = servings ? {
    ...initial.local,
    components: {
      ...initial.local.components,
      nutrition: Object.fromEntries(Object.entries(initial.local.components.nutrition).map(([id, nutrition]) => [
        id, { ...nutrition, servings: servings[id] ?? nutrition.servings },
      ])),
      physical: Object.fromEntries(Object.entries(initial.local.components.physical).map(([id, physical]) => {
        const original = initial.local.components.nutrition[id]?.servings;
        const ratio = original && servings[id] !== undefined ? servings[id] / original : 1;
        if (!Number.isSafeInteger(servings[id] ?? 1) || ratio <= 0) throw new Error("Invalid scenario supply");
        return [id, { ...physical, massG: physical.massG * ratio, volumeCm3: physical.volumeCm3 * ratio }];
      })),
    },
  } : initial.local;
  const routes = [
    { from: "kitchen", to: "school", distanceM: 120, traversable: true },
    { from: "school", to: "kitchen", distanceM: 120, traversable: true },
  ];
  // These are test connections and supplies, independent of the official world.
  const config: RuntimeConfig = {
    rulesVersion: runtimeRulesVersion, climate: breakfastClimate,
    prior: { ...breakfastPrior, knownConnections: [
      ...breakfastPrior.knownConnections,
      ...routes.map(route => ({ ...route, confidence: 0.8, sourceRef: "school-planner-fixture" })),
    ] },
    personality, abilities,
    schedule: breakfastSeed.scenarios.longRun.dailySchedule,
    replenishAt: breakfastSeed.scenarios.longRun.dailyWater.replenishAt,
    resources: [breakfastSeed.world.apple.id, breakfastSeed.scenarios.longRun.dailyWater.id].map(id => ({
      id, destination: breakfastSeed.world.desk.id, entity: local.entities[id],
      physical: local.components.physical[id], nutrition: local.components.nutrition[id],
      ...(servings?.[id] !== undefined ? { stockTarget: servings[id] } : {}),
      ...(local.components.appearance[id] ? { appearance: local.components.appearance[id] } : {}),
    })),
    knowledgeSources: local.knowledgeSources, sensoryRewards,
  };
  return {
    config, world: { ...initial, local: { ...local, connections: [...local.connections, ...routes] } },
    belief: openBreakfastBelief("water"), emotions: { ...emotions } as Emotion, satisfaction: { ...satisfaction } as Satisfaction,
  };
}

// The device scenario begins at midnight in the official map. The breakfast
// and long-run acceptance scenarios continue to call runtimeSeed().
export function deviceRuntimeSeed(menus: MealMenus = mealMenus): RuntimeSeed {
  const seed = runtimeSeed();
  const { spaces, connections } = scheduledMap();
  const actorId = "milna";
  const local: LocalWorld = {
    ...seed.world.local, spaces, connections,
    entities: { [actorId]: seed.world.local.entities[actorId] },
    relations: [{ group: "spatial", subject: actorId, predicate: "locatedIn", object: "home-2f/milna" }],
    environments: Object.fromEntries(Object.keys(spaces).map(id => [id, { temperatureC: seed.world.region.temperatureC, wetness: 0 }])),
    components: {
      ...seed.world.local.components,
      physical: {}, appearance: {}, surface: {}, nutrition: {},
      mobility: { [actorId]: { speedMps: scheduledSpeed } },
      body: { [actorId]: { energy: .75, fatigue: .1, hydration: .8, health: 1 } },
    },
  };
  const region = { ...seed.world.region, occurredAt: worldTime(0), nextWeatherAt: worldTime(seed.config.climate.intervalSeconds) };
  return {
    ...seed,
    config: { ...seed.config, dailyPlan: sharedPlan, placeLabels, mealMenus: menus,
      schedule: [], resources: [],
      abilities: { ...seed.config.abilities, speedMps: scheduledSpeed },
      prior: { ...seed.config.prior, knownConnections: connections.map(edge => ({
        ...edge, confidence: .95, sourceRef: "worldbuilding/daily-life/simulation.json",
      })) },
    },
    world: { ...seed.world, at: worldTime(0), local, region, regionHistory: [region] },
    belief: openBelief(actorId),
    memories: earlyMemories(actorId),
  };
}
