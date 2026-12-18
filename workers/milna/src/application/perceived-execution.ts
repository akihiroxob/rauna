import type { BeliefState } from "../domain/belief.js";
import { nextTemperatureAt, type Climate, type WeatherSource } from "../domain/global-world.js";
import { advanceExecution, type ExecutionState } from "../domain/operation-execution.js";
import { perceive } from "../domain/perception.js";
import { worldTime, type WorldTime } from "../domain/time.js";

export interface PerceivedExecution {
  execution: ExecutionState;
  belief: BeliefState;
}

export function beginPerceivedExecution(execution: ExecutionState, belief: BeliefState): PerceivedExecution {
  return { execution, belief: perceive(execution, belief) };
}

// The world may advance to an arbitrary checkpoint, but observations only take
// place at real events. Stop at operation completion so the next phases can run.
export function advancePerceivedExecution(
  state: PerceivedExecution, target: WorldTime, climate: Climate, source: WeatherSource,
  asleep = false,
): PerceivedExecution {
  let { execution, belief } = state;
  if (target < execution.at) return state;
  while (execution.at < target || execution.running?.endsAt === execution.at) {
    const nextMinute = worldTime((Math.floor(execution.at / 60) + 1) * 60);
    const nextEnvironment = Math.min(nextTemperatureAt(execution.at, climate), execution.region.nextWeatherAt ?? Infinity);
    const boundary = worldTime(Math.min(target, nextMinute, nextEnvironment));
    const previous = execution;
    execution = advanceExecution(execution, boundary, climate, source);
    const completion = execution.operationHistory.length > previous.operationHistory.length
      ? execution.operationHistory.at(-1) : undefined;
    if (completion || execution.at === nextMinute || execution.at === nextEnvironment) {
      belief = perceive(execution, belief, { asleep, completion });
    }
    if (completion) break;
  }
  return { execution, belief };
}
