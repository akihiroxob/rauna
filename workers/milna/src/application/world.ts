import { nextRandom } from "../domain/random.js";
import { daySeconds, worldTime, type RealTime, type WorldTime } from "../domain/time.js";
import { breakfastSeed } from "../config/breakfast-seed.js";

export interface Checkpoint {
  worldId: string;
  commitId: number;
  committedAt: RealTime;
  simulatedTo: WorldTime;
  rngState: number;
}

export interface InitialWorld {
  simulatedTo: WorldTime;
  rngState: number;
  weather: "rain" | "clear";
  fixture: typeof breakfastSeed;
}

export interface WorldStorage {
  initialize(worldId: string, initial: InitialWorld, committedAt: RealTime): Checkpoint;
}

// The demo starts on a fixed morning so a test never advances from the calendar epoch to today.
export const DEMO_START = breakfastSeed.startsAt;
export const DEMO_END = worldTime(2 * daySeconds - 1);
export const DEMO_RULES_VERSION = "breakfast-demo-v1";

export function openWorld(storage: WorldStorage, worldId: string, clock: () => RealTime): Checkpoint {
  // The established demo draws its initial weather from the seed. The rev.3
  // fixture supplies an explicit weather and keeps its RNG seed for later events.
  const rngState = nextRandom(breakfastSeed.rngSeed);
  return storage.initialize(worldId, {
    simulatedTo: DEMO_START,
    rngState,
    weather: rngState % 2 === 0 ? "clear" : "rain",
    fixture: breakfastSeed,
  }, clock());
}
