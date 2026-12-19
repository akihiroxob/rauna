import type { RegionState } from "./global-world.js";
import { spaceOf, type Body, type LocalWorld } from "./local-world.js";

export type Motion = "idle" | "move" | "rest";

export function clamp(value: number): number {
  return Math.max(0, Math.min(1, value));
}

export function energyCritical(energy: number): boolean {
  return energy < 0.10 - 1e-9;
}

export function fatigueCritical(fatigue: number): boolean {
  return fatigue > 0.90 + 1e-9;
}

function approachTemperature(temperatureC: number, ambient: number, hours: number): number {
  return ambient + (temperatureC - ambient) * Math.exp(-0.5 * hours);
}

export function advanceBody(body: Body, hours: number, motion: Motion): Body {
  const energyRate = motion === "rest" ? 0.04 : motion === "move" ? 0.12 : 0.08;
  const fatigueRate = motion === "rest" ? -0.25 : motion === "move" ? 0.16 : 0.04;
  return {
    energy: clamp(body.energy - energyRate * hours),
    fatigue: clamp(body.fatigue + fatigueRate * hours),
    hydration: clamp(body.hydration - 0.03 * hours),
    health: body.health,
  };
}

export function advanceLocal(
  world: LocalWorld, region: RegionState, seconds: number, motions: Readonly<Record<string, Motion>>,
): LocalWorld {
  const hours = seconds / 3600;
  const rain = region.weather === "rain";
  const environments = Object.fromEntries(Object.entries(world.environments).map(([id, space]) => [id, {
    temperatureC: approachTemperature(space.temperatureC, region.temperatureC, hours),
    wetness: world.spaces[id].outdoors ? clamp(space.wetness + (rain ? 0.30 : -0.12) * hours) : space.wetness,
  }]));
  const body = Object.fromEntries(Object.entries(world.components.body).map(([id, body]) => [
    id, advanceBody(body, hours, motions[id] ?? "idle"),
  ]));
  const thermal = Object.fromEntries(Object.entries(world.components.thermal).map(([id, item]) => [id, {
    // Use the regional ambient directly. The space itself also changes during this interval.
    temperatureC: approachTemperature(item.temperatureC, region.temperatureC, hours),
  }]));
  const biological = Object.fromEntries(Object.entries(world.components.biological).map(([id, plant]) => {
    if (!plant.alive) return [id, plant];
    const watered = rain && world.spaces[spaceOf(world, id)].outdoors;
    return [id, {
      ...plant,
      growth: clamp(plant.growth + 0.01 * hours),
      hydration: clamp(plant.hydration + (watered ? 0.10 : -0.02) * hours),
    }];
  }));
  return { ...world, environments, components: { ...world.components, body, thermal, biological } };
}
