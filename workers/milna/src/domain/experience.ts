import { worldTime, type WorldTime } from "./time.js";

export interface Preference {
  score: number;
  count: number;
  mean: number;
}

export const initialSweetPreference: Readonly<Preference> = { score: 0.6, count: 0, mean: 0 };
const learningRate = 0.2;
const retentionSeconds = 7 * 86_400;

export function learnPreference(previous: Readonly<Preference>, reward: number): Preference {
  if (!Number.isFinite(reward) || reward < -1 || reward > 1) throw new RangeError("Invalid reward");
  const count = previous.count + 1;
  return {
    score: previous.score + learningRate * (reward - previous.score),
    count,
    mean: previous.mean + (reward - previous.mean) / count,
  };
}

export interface MealMemory {
  id: number;
  kind: "sweet-apple";
  occurredAt: WorldTime;
  expiresAt: WorldTime;
}

export function rememberApple(activityId: number, occurredAt: WorldTime): MealMemory {
  return { id: activityId, kind: "sweet-apple", occurredAt, expiresAt: worldTime(occurredAt + retentionSeconds) };
}
