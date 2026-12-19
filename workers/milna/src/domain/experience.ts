export interface Preference {
  score: number;
  count: number;
  mean: number;
}

const learningRate = 0.2;

export function learnPreference(previous: Readonly<Preference>, reward: number): Preference {
  if (!Number.isFinite(reward) || reward < -1 || reward > 1) throw new RangeError("Invalid reward");
  const count = previous.count + 1;
  return {
    score: previous.score + learningRate * (reward - previous.score),
    count,
    mean: previous.mean + (reward - previous.mean) / count,
  };
}
