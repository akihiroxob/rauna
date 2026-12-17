import { worldTime, type WorldTime } from "./time.js";

export interface BreakfastState {
  location: "bedroom" | "kitchen";
  applePosition: "table" | "held" | "consumed";
  noticedApple: boolean;
  energy: number;
}

export type Operation = "move" | "observe" | "grasp" | "consume";
export interface Activity {
  occurredAt: WorldTime;
  kind: Operation;
  tasteReward?: number;
}

export interface BreakfastRules {
  start: WorldTime;
  secondsPerOperation: number;
  appleEnergy: number;
  appleTasteReward: number;
}

export const initialBreakfast: Readonly<BreakfastState> = {
  location: "bedroom",
  applePosition: "table",
  noticedApple: false,
  energy: 0.3,
};

const operations: readonly Operation[] = ["move", "observe", "grasp", "consume"];

function apply(state: BreakfastState, operation: Operation, appleEnergy: number): void {
  switch (operation) {
    case "move":
      if (state.location !== "bedroom") throw new Error("Already in the kitchen");
      state.location = "kitchen";
      break;
    case "observe":
      if (state.location !== "kitchen" || state.applePosition !== "table") {
        throw new Error("The apple is out of sight");
      }
      state.noticedApple = true;
      break;
    case "grasp":
      if (!state.noticedApple || state.location !== "kitchen" || state.applePosition !== "table") {
        throw new Error("The apple cannot be picked up");
      }
      state.applePosition = "held";
      break;
    case "consume":
      if (state.applePosition !== "held") throw new Error("Milna is not holding the apple");
      state.applePosition = "consumed";
      state.energy = Math.min(1, state.energy + appleEnergy);
      break;
  }
}

export function advanceBreakfast(
  current: Readonly<BreakfastState>,
  from: WorldTime,
  target: WorldTime,
  rules: BreakfastRules,
): { state: BreakfastState; activities: Activity[] } {
  const state = { ...current };
  const activities: Activity[] = [];
  for (const [index, operation] of operations.entries()) {
    const occurredAt = worldTime(rules.start + (index + 1) * rules.secondsPerOperation);
    if (occurredAt > target) break;
    // A saved checkpoint already includes any operation completed at its boundary.
    if (occurredAt <= from) continue;
    apply(state, operation, rules.appleEnergy);
    activities.push(operation === "consume"
      ? { occurredAt, kind: operation, tasteReward: rules.appleTasteReward }
      : { occurredAt, kind: operation });
  }
  return { state, activities };
}
