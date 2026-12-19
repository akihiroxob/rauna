import { changeRegion, nextTemperatureAt, type Climate, type RegionState, type WeatherSource } from "./global-world.js";
import type { LocalWorld } from "./local-world.js";
import { worldTime, type WorldTime } from "./time.js";
import { advanceLocal, type Motion } from "./world-laws.js";

export interface WorldPhysics {
  at: WorldTime;
  rngState: number;
  region: RegionState;
  regionHistory: readonly RegionState[];
  local: LocalWorld;
}

export function advanceWorldPhysics(
  current: WorldPhysics, target: WorldTime, climate: Climate, source: WeatherSource,
  motions: Readonly<Record<string, Motion>> = {},
): WorldPhysics {
  if (target <= current.at) return current;
  let { at, local, region, rngState } = current;
  const regionHistory = [...current.regionHistory];
  while (at < target) {
    const boundary = Math.min(nextTemperatureAt(at, climate), region.nextWeatherAt ?? Infinity);
    const end = worldTime(Math.min(target, boundary));
    // Settle the elapsed interval under its old environment. New weather takes
    // effect at the boundary and applies only to time after it.
    local = advanceLocal(local, region, end - at, motions);
    at = end;
    if (at === boundary) {
      ({ region, rngState } = changeRegion(region, climate, source, at, rngState));
      regionHistory.push(region);
    }
  }
  return { at, local, region, rngState, regionHistory };
}
