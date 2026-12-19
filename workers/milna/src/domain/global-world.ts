import { nextRandom } from "./random.js";
import { daySeconds, worldTime, type WorldTime } from "./time.js";

export type Weather = "rain" | "cloudy" | "clear";

export interface Climate {
  intervalSeconds: number;
  baseTemperatureC: number;
  rainBelow: number;
  cloudyBelow: number;
  weatherAdjustmentC: Readonly<Record<Weather, number>>;
  dayStartsAt: WorldTime;
  nightStartsAt: WorldTime;
  dayAdjustmentC: number;
  nightAdjustmentC: number;
  magicDensity: number;
}

export interface RegionState {
  regionId: string;
  occurredAt: WorldTime;
  weather: Weather;
  temperatureC: number;
  magicDensity: number;
  // Test scenarios can explicitly supply all weather changes in the interval.
  nextWeatherAt: WorldTime | null;
}

export interface WeatherEvent {
  at: WorldTime;
  weather: Weather;
}

export type WeatherSource = { kind: "climate" } | { kind: "fixture"; events: readonly WeatherEvent[] };

export function validateWeatherSource(source: WeatherSource, startsAt: WorldTime) {
  if (source.kind === "climate") return;
  let previous = startsAt;
  for (const event of source.events) {
    if (worldTime(event.at) <= previous) throw new Error("Fixture weather events must be in increasing time order");
    previous = event.at;
  }
}

export function nextWeatherAt(after: WorldTime, climate: Climate, source: WeatherSource): WorldTime | null {
  if (source.kind === "fixture") return source.events.find(event => event.at > after)?.at ?? null;
  return worldTime((Math.floor(after / climate.intervalSeconds) + 1) * climate.intervalSeconds);
}

export function nextTemperatureAt(after: WorldTime, climate: Climate): WorldTime {
  const sinceMidnight = after % daySeconds;
  const midnight = after - sinceMidnight;
  if (sinceMidnight < climate.dayStartsAt) return worldTime(midnight + climate.dayStartsAt);
  if (sinceMidnight < climate.nightStartsAt) return worldTime(midnight + climate.nightStartsAt);
  return worldTime(midnight + daySeconds + climate.dayStartsAt);
}

export function changeRegion(
  current: RegionState, climate: Climate, source: WeatherSource, at: WorldTime, rngState: number,
) {
  const weatherBoundary = at === current.nextWeatherAt;
  let weather = current.weather;
  if (weatherBoundary) {
    if (source.kind === "fixture") {
      const event = source.events.find(event => event.at === at);
      if (!event) throw new Error("Missing fixture weather event");
      weather = event.weather;
    } else {
      rngState = nextRandom(rngState);
      const roll = rngState / 0x1_0000_0000;
      weather = roll < climate.rainBelow ? "rain" : roll < climate.cloudyBelow ? "cloudy" : "clear";
    }
  }
  const sinceMidnight = at % daySeconds;
  const day = sinceMidnight >= climate.dayStartsAt && sinceMidnight < climate.nightStartsAt;
  return {
    rngState,
    region: {
      ...current, occurredAt: at, weather,
      temperatureC: climate.baseTemperatureC + climate.weatherAdjustmentC[weather] +
        (day ? climate.dayAdjustmentC : climate.nightAdjustmentC),
      nextWeatherAt: weatherBoundary ? nextWeatherAt(at, climate, source) : current.nextWeatherAt,
    },
  };
}
