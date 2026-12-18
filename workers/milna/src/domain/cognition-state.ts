import type { Body } from "./local-world.js";
import type { FactValue } from "./belief.js";
import type { WorldTime } from "./time.js";
import { clamp } from "./world-laws.js";

export interface Personality {
  curiosity: number;
  sociability: number;
  sensitivity: number;
  caution: number;
  persistence: number;
}

export interface Emotion {
  joy: number;
  sadness: number;
  fear: number;
  anger: number;
  surprise: number;
}

export interface Satisfaction {
  exploration: number;
  social: number;
}

export interface Commitment {
  id: string;
  startsAt: WorldTime;
  endsAt: WorldTime;
  locationId?: string;
  purpose: string;
  importance: number;
  status: "pending" | "active" | "completed" | "missed" | "cancelled";
}

export const dimensions = ["nutrition", "rest", "comfort", "safety", "exploration", "social"] as const;
export type Dimension = typeof dimensions[number];
export type Metrics = Record<Dimension, number>;
export type GoalCondition =
  | { kind: "metric"; key: Dimension; atLeast: number }
  | { kind: "fact"; subjectId: string; predicate: string; value: FactValue };

export interface Goal {
  dimension: Dimension;
  priority: number;
  condition: GoalCondition;
  deadline?: WorldTime;
  required?: "safety" | "schedule";
  commitmentId?: string;
  minimumRestSeconds?: number;
}

export interface SelfAbilities {
  speedMps: number;
  capacityCount: number;
  maxLoadG: number;
}

export function decayCognition(emotions: Emotion, satisfaction: Satisfaction, seconds: number) {
  const decay = (value: number, half: number) => value * 2 ** (-seconds / half);
  const hours = seconds / 3600;
  return {
    emotions: {
      joy: decay(emotions.joy, 3600), sadness: decay(emotions.sadness, 7200),
      fear: decay(emotions.fear, 1800), anger: decay(emotions.anger, 1800), surprise: decay(emotions.surprise, 300),
    },
    satisfaction: {
      exploration: clamp(satisfaction.exploration - 0.05 * hours),
      social: clamp(satisfaction.social - 0.03 * hours),
    },
  };
}

export function fulfillment(
  body: Body, satisfaction: Satisfaction, temperatureC: number, wetness: number,
  meanPreference: number, perceivedHazard: number,
): Metrics {
  return {
    nutrition: clamp(body.energy),
    rest: clamp(1 - body.fatigue),
    comfort: clamp(0.6 - Math.abs(temperatureC - 20) * 0.02 - wetness * 0.25 + 0.20 * meanPreference),
    safety: clamp(Math.min(body.health, body.hydration) - perceivedHazard),
    exploration: clamp(satisfaction.exploration),
    social: clamp(satisfaction.social),
  };
}

export function needs(metrics: Metrics): Metrics {
  return Object.fromEntries(dimensions.map(key => [key, 1 - metrics[key]])) as Metrics;
}

export function valuationWeights(metrics: Metrics, personality: Personality, emotion: Emotion, atSchool: boolean): Metrics {
  const base: Metrics = { nutrition: 1.4, rest: 1.2, comfort: 1, safety: 1.5, exploration: 1, social: 1 };
  const factor: Metrics = {
    nutrition: 1, rest: 1, comfort: 0.5 + personality.sensitivity,
    safety: (0.5 + personality.caution) * (1 + 0.5 * emotion.fear),
    exploration: (0.5 + personality.curiosity) * (1 + 0.2 * emotion.joy) * (atSchool ? 2 : 1),
    social: 0.5 + personality.sociability,
  };
  const currentNeeds = needs(metrics);
  return Object.fromEntries(dimensions.map(key => [key, base[key] * (0.25 + currentNeeds[key]) * factor[key]])) as Metrics;
}

export function value(metrics: Metrics, weights: Metrics): number {
  return dimensions.reduce((sum, key) => sum + weights[key] * metrics[key], 0) /
    dimensions.reduce((sum, key) => sum + weights[key], 0);
}
