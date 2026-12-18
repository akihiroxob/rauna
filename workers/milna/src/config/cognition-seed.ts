import type { Emotion, Personality, Satisfaction, SelfAbilities } from "../domain/cognition-state.js";
import type { KnownKind } from "../domain/subjective-state.js";

// Synthetic cognition defaults from rev.3 §7.1. These are subjective inputs;
// they are independent of the actual component values of each individual item.
export const personality: Personality = { curiosity: 0.85, sociability: 0.75, sensitivity: 0.80, caution: 0.55, persistence: 0.70 };
export const emotions: Emotion = { joy: 0, sadness: 0, fear: 0, anger: 0, surprise: 0 };
export const satisfaction: Satisfaction = { exploration: 0.5, social: 0.5 };
export const abilities: SelfAbilities = { speedMps: 1.2, capacityCount: 2, maxLoadG: 3000 };

// The prior is a learned expectation about a KIND. Execution must still check
// the actual item. In particular, these estimates never reveal its actual taste.
export const knownKinds: readonly KnownKind[] = [
  {
    kind: "apple", confidence: 0.8, sourceRef: "breakfast-kind-knowledge-v1",
    expectations: [
      { predicate: "nutrition.expectedTaste", value: "sweet" },
      { predicate: "nutrition.edible", value: true },
      { predicate: "nutrition.expectedEnergy", value: 0.25 },
      { predicate: "nutrition.expectedHydration", value: 0 },
      { predicate: "physical.movable", value: true },
      { predicate: "physical.massG", value: 180 },
      { predicate: "physical.volumeCm3", value: 180 },
    ],
  },
  {
    kind: "water", confidence: 0.8, sourceRef: "breakfast-kind-knowledge-v1",
    expectations: [
      { predicate: "nutrition.edible", value: true },
      { predicate: "nutrition.expectedEnergy", value: 0 },
      { predicate: "nutrition.expectedHydration", value: 0.25 },
      { predicate: "physical.movable", value: true },
      { predicate: "physical.massG", value: 300 },
      { predicate: "physical.volumeCm3", value: 300 },
    ],
  },
  {
    kind: "desk", confidence: 0.8, sourceRef: "breakfast-kind-knowledge-v1",
    expectations: [
      { predicate: "surface.present", value: true },
      { predicate: "surface.maxLoadG", value: 20000 },
    ],
  },
];
