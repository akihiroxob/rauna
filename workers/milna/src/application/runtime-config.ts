import { breakfastSeed } from "../config/breakfast-seed.js";
import { abilities, emotions, personality, satisfaction } from "../config/cognition-seed.js";
import { sensoryRewards } from "../config/sensory-rewards.js";
import type { Emotion, Personality, Satisfaction, SelfAbilities } from "../domain/cognition-state.js";
import type { Climate } from "../domain/global-world.js";
import type { SensoryRewards } from "../domain/experience-learning.js";
import type { LocalWorld } from "../domain/local-world.js";
import type { PriorKnowledge } from "../domain/subjective-state.js";
import type { WorldTime } from "../domain/time.js";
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
}

export interface RuntimeConfig {
  rulesVersion: string;
  climate: Climate;
  prior: PriorKnowledge;
  personality: Personality;
  abilities: SelfAbilities;
  schedule: readonly { kind: string; space: string; startsAt: WorldTime; endsAt: WorldTime }[];
  replenishAt: WorldTime;
  resources: readonly ResourceTemplate[];
  knowledgeSources: LocalWorld["knowledgeSources"];
  sensoryRewards: SensoryRewards;
}

export function runtimeSeed() {
  const initial = openBreakfastWorld(climateSource, "water");
  const local = initial.local;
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
      ...(local.components.appearance[id] ? { appearance: local.components.appearance[id] } : {}),
    })),
    knowledgeSources: local.knowledgeSources, sensoryRewards,
  };
  return {
    config, world: { ...initial, local: { ...local, connections: [...local.connections, ...routes] } },
    belief: openBreakfastBelief("water"), emotions: { ...emotions } as Emotion, satisfaction: { ...satisfaction } as Satisfaction,
  };
}
