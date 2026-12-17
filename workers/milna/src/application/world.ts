import { nextRandom } from "../domain/random.js";
import { daySeconds, worldTime, type RealTime, type WorldTime } from "../domain/time.js";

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
}

export interface WorldStorage {
  initialize(worldId: string, initial: InitialWorld, committedAt: RealTime): Checkpoint;
}

export interface WorldOptions {
  clock: () => RealTime;
  seed: number;
  startsAt: WorldTime;
}

// The demo starts on a fixed morning so a test never advances from the calendar epoch to today.
export const DEMO_START = worldTime(7 * 3600);
export const DEMO_END = worldTime(2 * daySeconds - 1);
export const DEMO_SEED = 12345;
export const DEMO_RULES_VERSION = "breakfast-demo-v1";

export function openWorld(storage: WorldStorage, worldId: string, options: WorldOptions): Checkpoint {
  const rngState = nextRandom(options.seed);
  return storage.initialize(worldId, {
    simulatedTo: options.startsAt,
    rngState,
    weather: rngState % 2 === 0 ? "clear" : "rain",
  }, options.clock());
}
