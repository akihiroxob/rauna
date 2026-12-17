import { daySeconds, worldTime } from "../domain/time.js";

const at = (hour: number, minute = 0) => worldTime(hour * 3600 + minute * 60);

// Synthetic rev.3 §3 and §12.1 data. Keep scenario inputs separate so they can
// drive the same world without becoming part of its climate or initial state.
export const breakfastSeed = {
  id: "breakfast-rev3-v1",
  startsAt: at(7),
  rngSeed: 12345,
  world: {
    region: {
      id: "town",
      initialWeather: "cloudy",
      initialTemperatureC: 18,
      climate: {
        intervalSeconds: 3 * 3600,
        baseTemperatureC: 18,
        rainBelow: 0.2,
        cloudyBelow: 0.5,
        weatherAdjustmentC: { rain: -3, cloudy: -1, clear: 0 },
        dayStartsAt: at(6),
        nightStartsAt: at(18),
        dayAdjustmentC: 2,
        nightAdjustmentC: -2,
        magicDensity: 0.7,
      },
    },
    spaces: [
      { id: "bedroom", outdoors: false, hasWindow: true },
      { id: "garden", outdoors: true, hasWindow: false },
      { id: "kitchen", outdoors: false, hasWindow: false },
      { id: "school", outdoors: false, hasWindow: false },
    ],
    // The school and garden are places in the fixture. Only the breakfast
    // route has a distance specified for the movement acceptance test.
    connections: [
      { from: "bedroom", to: "kitchen", distanceM: 12 },
      { from: "kitchen", to: "bedroom", distanceM: 12 },
    ],
    desk: { id: "desk_001", space: "kitchen" },
    apple: {
      id: "apple_001", on: "desk_001", massG: 180, volumeCm3: 180,
      nutrition: { servings: 1, energyGain: 0.25, hydrationGain: 0, taste: "sweet", edible: true },
    },
    milna: {
      id: "milna", space: "bedroom", speedMps: 1.2,
      body: { energy: 0.3, fatigue: 0.12, hydration: 0.8, health: 1 },
      preferences: { "taste:sweet": 0.6 },
      initialBelief: {
        knownRoute: { from: "bedroom", to: "kitchen", distanceM: 12 },
        lastSeen: { entity: "apple_001", on: "desk_001" },
        expectedTaste: { kind: "apple", taste: "sweet" },
      },
    },
  },
  scenarios: {
    breakfast: {
      checkpointAt: at(7, 30),
      weatherEvents: [
        { at: at(7, 2), weather: "rain" },
        { at: at(11, 45), weather: "clear" },
      ],
    },
    // Use the demo's school and sleep times as test inputs for the long run.
    longRun: {
      dailySchedule: [
        { kind: "school", space: "school", startsAt: at(8, 5), endsAt: at(15, 14) },
        { kind: "sleep", space: "bedroom", startsAt: at(21), endsAt: worldTime(daySeconds + at(7)) },
      ],
      dailyWater: {
        id: "water_001", on: "desk_001", replenishAt: at(7),
        nutrition: { servings: 3, energyGain: 0, hydrationGain: 0.25, taste: "other", edible: true },
      },
    },
  },
} as const;
