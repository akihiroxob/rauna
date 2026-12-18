import type { SensoryRewards } from "../domain/experience-learning.js";

// Synthetic baseline sensory responses from rev.3 §8.2. Unknown features
// receive no preference update; a visual color has independent evidence.
export const sensoryRewards: SensoryRewards = {
  "taste:sweet": { reward: 0.85 },
  "taste:sour": { reward: -0.3 },
  "taste:bitter": { reward: -0.5 },
  "taste:other": { reward: 0 },
  "color:blue": { reward: 0.8 },
  "contact:thorn": { reward: -0.8, danger: 1 },
};
