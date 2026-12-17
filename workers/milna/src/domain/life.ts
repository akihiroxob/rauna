import { advanceBreakfast, initialBreakfast, type Activity, type BreakfastRules, type BreakfastState } from "./breakfast.js";
import { advanceRoutine, type RoutineActivity, type RoutineState } from "./routine.js";
import { daySeconds, worldTime, type WorldTime } from "./time.js";

type LifeActivity = Activity | { occurredAt: WorldTime; kind: RoutineActivity };

export function advanceLife(
  state: BreakfastState,
  routine: RoutineState,
  from: WorldTime,
  target: WorldTime,
  breakfast: BreakfastRules,
) {
  const activities: LifeActivity[] = [];
  const weather: { occurredAt: WorldTime; weather: RoutineState["weather"] }[] = [];
  let cursor = from;
  while (cursor < target) {
    const dayStart = Math.floor(cursor / daySeconds) * daySeconds;
    const nextDay = worldTime(dayStart + daySeconds);
    const through = worldTime(Math.min(target, nextDay));
    const meal = advanceBreakfast(state, cursor, through, {
      ...breakfast, start: worldTime(dayStart + breakfast.start),
    });
    const day = advanceRoutine(routine, cursor, through, dayStart);
    activities.push(...[...meal.activities, ...day.activities].sort((a, b) => a.occurredAt - b.occurredAt));
    weather.push(...day.weather);
    // The fixture puts out a fresh apple each day. Body energy and rest carry across midnight.
    state = through === nextDay ? { ...initialBreakfast, energy: meal.state.energy } : meal.state;
    routine = day.state;
    cursor = through;
  }
  return { state, routine, activities, weather };
}
