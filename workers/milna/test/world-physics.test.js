import assert from "node:assert/strict";
import { test } from "node:test";
import { breakfastClimate, openBreakfastWorld } from "../.build/test/application/breakfast-world.mjs";
import { spaceOf, withRelations } from "../.build/test/domain/local-world.mjs";
import { advanceWorldPhysics } from "../.build/test/domain/world-physics.mjs";

const climate = { kind: "climate" };
const spatial = (subject, predicate, object) => ({ group: "spatial", subject, predicate, object });
const closeTo = (value, expected) => assert.ok(Math.abs(value - expected) < 1e-9, `${value} ≠ ${expected}`);

test("T02: positions reject invalid parents without changing the world or history", () => {
  const state = openBreakfastWorld(climate);
  const { local } = state;
  const before = structuredClone(state);
  const { relations } = local;
  assert.equal(spaceOf(local, "apple_001"), "kitchen");
  const withoutApple = relations.filter(relation => relation.subject !== "apple_001");
  const withoutDesk = relations.filter(relation => relation.subject !== "desk_001");
  assert.throws(() => withRelations(local, [...relations, spatial("apple_001", "locatedIn", "bedroom")]), /Multiple/);
  assert.throws(() => withRelations(local, [...withoutApple, spatial("apple_001", "locatedIn", "missing")]), /space/);
  assert.throws(() => withRelations(local, [...withoutApple, spatial("apple_001", "on", "missing")]), /exist/);
  assert.throws(() => withRelations(local, [...withoutApple, spatial("apple_001", "on", "apple_001")]), /Self/);
  assert.throws(() => withRelations(local, [...withoutDesk, spatial("desk_001", "on", "apple_001")]), /cycle/);
  assert.throws(() => withRelations(local, withoutDesk), /no spatial parent/);
  assert.deepEqual(state, before);

  const held = withRelations(local, [
    ...withoutApple,
    spatial("apple_001", "heldBy", "milna"),
    { group: "structural", subject: "apple_001", predicate: "attachedTo", object: "desk_001" },
  ]);
  assert.equal(spaceOf(held, "apple_001"), "bedroom");
  const moved = withRelations(held, [
    ...held.relations.filter(relation => relation.subject !== "milna"),
    spatial("milna", "locatedIn", "garden"),
  ]);
  assert.equal(spaceOf(moved, "apple_001"), "garden");
  assert.deepEqual(state, before);
});

test("T08: a rain event changes the following interval and leaves the prior one dry", () => {
  const source = { kind: "fixture", events: [{ at: 7 * 3600 + 15 * 60, weather: "rain" }] };
  const state = openBreakfastWorld(source);
  state.local.environments.garden.wetness = 0.2;
  state.local.environments.bedroom.wetness = 0.2;
  const rainAt = source.events[0].at;
  const target = rainAt + 15 * 60;
  const atRain = advanceWorldPhysics(state, rainAt, breakfastClimate, source);
  const whole = advanceWorldPhysics(state, target, breakfastClimate, source);
  const split = advanceWorldPhysics(atRain, target, breakfastClimate, source);
  closeTo(atRain.local.environments.garden.wetness, 0.17);
  closeTo(whole.local.environments.garden.wetness, 0.245);
  closeTo(whole.local.environments.bedroom.wetness, 0.2);
  closeTo(whole.local.components.body.milna.hydration, 0.785);
  assert.deepEqual(whole, split);
  assert.equal(whole.rngState, state.rngState);
  assert.deepEqual(whole.regionHistory.map(({ occurredAt, weather, temperatureC }) => [occurredAt, weather, temperatureC]), [
    [25200, "cloudy", 18], [rainAt, "rain", 17],
  ]);
});

test("climate draws at fixed weather boundaries and records temperature-only changes", () => {
  const state = openBreakfastWorld(climate);
  const rules = { ...breakfastClimate, nightStartsAt: 17 * 3600 };
  const whole = advanceWorldPhysics(state, 18 * 3600, rules, climate);
  const ten = advanceWorldPhysics(state, 10 * 3600, rules, climate);
  const five = advanceWorldPhysics(ten, 17 * 3600, rules, climate);
  assert.equal(ten.rngState, 3336926330);
  assert.equal(five.rngState, 2816511904);
  assert.equal(five.region.nextWeatherAt, 18 * 3600);
  assert.equal(whole.rngState, 1955480042);
  assert.deepEqual(whole.regionHistory.map(({ occurredAt, weather }) => [occurredAt, weather]), [
    [25200, "cloudy"], [32400, "clear"], [43200, "cloudy"], [54000, "clear"], [61200, "clear"], [64800, "cloudy"],
  ]);
  assert.equal(whole.regionHistory[4].temperatureC, 16);
  assert.deepEqual(whole.regionHistory, advanceWorldPhysics(five, 18 * 3600, rules, climate).regionHistory);
});

test("movement and rest alter body rates, and regional heat integrates across arbitrary splits", () => {
  const source = { kind: "fixture", events: [{ at: 8 * 3600, weather: "rain" }] };
  const state = openBreakfastWorld(source);
  state.local.entities.flower = { id: "flower", kind: "plant", exists: true };
  state.local = withRelations(state.local, [
    ...state.local.relations, spatial("flower", "locatedIn", "garden"),
  ]);
  state.local.components.thermal.apple_001 = { temperatureC: 24 };
  state.local.components.biological.flower = { growth: 0.85, hydration: 0.7, alive: true };

  const moved = advanceWorldPhysics(state, state.at + 10, breakfastClimate, source, { milna: "move" });
  closeTo(moved.local.components.body.milna.energy, 0.3 - 0.12 * (10 / 3600));
  closeTo(moved.local.components.body.milna.fatigue, 0.12 + 0.16 * (10 / 3600));
  const rested = advanceWorldPhysics(moved, moved.at + 3600, breakfastClimate, source, { milna: "rest" });
  closeTo(rested.local.components.body.milna.energy, moved.local.components.body.milna.energy - 0.04);
  assert.equal(rested.local.components.body.milna.fatigue, 0);
  assert.equal(rested.local.components.body.milna.health, 1);

  const whole = advanceWorldPhysics(state, 9 * 3600, breakfastClimate, source);
  const split = [7.5, 8.25, 9].reduce((previous, hour) =>
    advanceWorldPhysics(previous, hour * 3600, breakfastClimate, source), state);
  const expectedTemperature = 17 + (18 + (24 - 18) * Math.exp(-0.5) - 17) * Math.exp(-0.5);
  closeTo(whole.local.components.thermal.apple_001.temperatureC, expectedTemperature);
  closeTo(split.local.components.thermal.apple_001.temperatureC, expectedTemperature);
  closeTo(whole.local.components.biological.flower.hydration, 0.78);
  closeTo(split.local.components.biological.flower.hydration, 0.78);
  closeTo(whole.local.components.biological.flower.growth, 0.87);
  assert.deepEqual(whole.regionHistory, split.regionHistory);
  assert.equal(advanceWorldPhysics(whole, state.at, breakfastClimate, source), whole);
});
