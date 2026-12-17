import { daySeconds, worldTime, type WorldTime } from "./time.js";

const at = (hour: number, minute = 0) => worldTime(hour * 3600 + minute * 60);

export type RoutineActivity = "school" | "rest" | "sleep";
type Weather = "clear" | "rain";

export interface RoutineState {
  occupied: "home" | RoutineActivity;
  until: WorldTime | null;
  weather: Weather;
  wetness: number;
  fatigue: number;
}

type Event = { at: WorldTime } & (
  | { kind: "rain" | "clear" | "finish" }
  | { kind: "start"; activity: RoutineActivity; until: WorldTime }
);

// Local times for the repeating school-day fixture.
const schedule: readonly Event[] = [
  { at: at(7), kind: "finish" },
  { at: at(7, 30), kind: "rain" },
  { at: at(8, 5), kind: "start", activity: "school", until: at(15, 14) },
  { at: at(12), kind: "clear" },
  { at: at(15, 14), kind: "finish" },
  { at: at(16), kind: "start", activity: "rest", until: at(16, 30) },
  { at: at(16, 30), kind: "finish" },
  { at: at(21), kind: "start", activity: "sleep", until: worldTime(daySeconds + at(7)) },
];
const maxFatigue = 43_200;
const restThreshold = 6 * 3600;

export function advanceRoutine(
  current: Readonly<RoutineState>,
  from: WorldTime,
  target: WorldTime,
  dayStart: number,
) {
  const state = { ...current };
  const activities: { kind: RoutineActivity; occurredAt: WorldTime }[] = [];
  const weather: { weather: Weather; occurredAt: WorldTime }[] = [];
  let cursor = from;

  function integrate(at: WorldTime) {
    // Store an integer so subdividing a dry or wet interval gives the same result.
    const rate = state.weather === "rain" ? 1 : -1;
    const elapsed = at - cursor;
    state.wetness = Math.max(0, Math.min(3600, state.wetness + rate * elapsed));
    const fatigueRate = state.occupied === "rest" || state.occupied === "sleep" ? -3 : 1;
    state.fatigue = Math.max(0, Math.min(maxFatigue, state.fatigue + fatigueRate * elapsed));
    cursor = at;
  }

  for (const event of schedule) {
    const eventTime = worldTime(dayStart + event.at);
    if (eventTime <= from) continue;
    if (eventTime > target) break;
    integrate(eventTime);
    switch (event.kind) {
      case "rain":
      case "clear":
        if (state.weather !== event.kind) {
          state.weather = event.kind;
          weather.push({ weather: event.kind, occurredAt: eventTime });
        }
        break;
      case "finish":
        if (state.occupied !== "home" && state.until === eventTime) {
          if (state.occupied !== "sleep") activities.push({ kind: state.occupied, occurredAt: eventTime });
          state.occupied = "home";
          state.until = null;
        }
        break;
      case "start":
        if (event.activity === "rest" && state.fatigue < restThreshold) break;
        state.occupied = event.activity;
        state.until = worldTime(dayStart + event.until);
        if (state.occupied === "sleep") activities.push({ kind: "sleep", occurredAt: eventTime });
    }
  }
  integrate(target);
  return { state, activities, weather };
}
