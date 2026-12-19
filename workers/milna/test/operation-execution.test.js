import assert from "node:assert/strict";
import { test } from "node:test";
import { breakfastClimate, openBreakfastWorld, previewBreakfastOperations } from "../.build/test/application/breakfast-world.mjs";
import { parentOf, removeEntity, spaceOf, withRelations } from "../.build/test/domain/local-world.mjs";
import {
  advanceExecution, beginExecution, interruptOperation, startOperation,
} from "../.build/test/domain/operation-execution.mjs";
import { advanceWorldPhysics } from "../.build/test/domain/world-physics.mjs";

const actorId = "milna";
const source = { kind: "fixture", events: [{ at: 25320, weather: "rain" }, { at: 42300, weather: "clear" }] };
const spatial = (subject, predicate, object) => ({ group: "spatial", subject, predicate, object });
const move = { kind: "move", actorId, destinationId: "kitchen" };
const grasp = { kind: "grasp", actorId, targetId: "apple_001" };
const consume = { kind: "consume", actorId, targetId: "apple_001", amount: 1 };
const place = { kind: "place", actorId, targetId: "apple_001", destinationId: "desk_001", relation: "on" };
const world = () => beginExecution(openBreakfastWorld(source));
const advance = (state, at) => advanceExecution(state, at, breakfastClimate, source);
const closeTo = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} ≠ ${b}`);

function run(state, id, operation) {
  const started = startOperation(state, id, operation);
  return started.running ? advance(started, started.running.endsAt) : started;
}

function positioned(state, relation) {
  return { ...state, local: withRelations(state.local, [
    ...state.local.relations.filter(existing => existing.group !== "spatial" || existing.subject !== relation.subject),
    relation,
  ]) };
}

function rejected(state, id, operation, reason) {
  const failed = startOperation(state, id, operation);
  assert.equal(failed.running, null);
  assert.equal(failed.local, state.local);
  assert.equal(failed.at, state.at);
  assert.deepEqual(failed.operationHistory.at(-1), { id, operation, at: state.at, status: "failed", reason });
  return failed;
}

test("T03: movement takes ten seconds and a held item follows only at completion", () => {
  const state = positioned(world(), spatial("apple_001", "heldBy", actorId));
  const started = startOperation(state, "move", move);
  assert.equal(started.running.endsAt, state.at + 10);
  const nine = advance(started, state.at + 9);
  assert.equal(spaceOf(nine.local, actorId), "bedroom");
  assert.equal(spaceOf(nine.local, "apple_001"), "bedroom");
  const ten = advance(nine, state.at + 10);
  assert.equal(spaceOf(ten.local, actorId), "kitchen");
  assert.equal(spaceOf(ten.local, "apple_001"), "kitchen");
  assert.equal(ten.running, null);
  assert.equal(ten.operationHistory.at(-1).status, "completed");
  assert.deepEqual(advance(ten, state.at + 10), ten);
  assert.equal(startOperation(ten, "move", move), ten);
  assert.equal(spaceOf(state.local, actorId), "bedroom");
});

test("T04: grasp/place enforce closed containers, total weight, capacity and atomic positions", () => {
  let state = run(world(), "move", move);
  const { local } = state;
  local.entities.bag = { id: "bag", kind: "bag", exists: true };
  local.components.physical.bag = { massG: 2900, volumeCm3: 500, movable: true };
  local.components.container.bag = { capacityCm3: 100, isOpen: false };
  state = positioned(state, spatial("bag", "locatedIn", "kitchen"));
  state = positioned(state, spatial("apple_001", "inside", "bag"));
  rejected(state, "closed", grasp, "not_reachable");
  // The bag itself can be reached, but its contents add to its total mass.
  rejected(state, "heavy-bag", { kind: "grasp", actorId, targetId: "bag" }, "over_capacity");
  state.local.components.container.bag = { capacityCm3: 100, isOpen: true };
  state = run(state, "grasp", grasp);
  assert.equal(parentOf(state.local, "apple_001").predicate, "heldBy");
  rejected(state, "full-bag", { ...place, destinationId: "bag", relation: "inside" }, "over_capacity");
  state.local.components.container.bag = { capacityCm3: 1000, isOpen: false };
  rejected(state, "closed-place", { ...place, destinationId: "bag", relation: "inside" }, "blocked");
  state.local.components.surface.desk_001 = { areaCm2: 8000, maxLoadG: 100 };
  rejected(state, "overload", place, "over_capacity");
  state.local.components.manipulator[actorId] = { capacityCount: 1, maxLoadG: 3000 };
  rejected(state, "full-hand", { kind: "grasp", actorId, targetId: "bag" }, "over_capacity");
  state.local.components.container.bag = { capacityCm3: 1000, isOpen: true };
  const placing = startOperation(state, "place", { ...place, destinationId: "bag", relation: "inside" });
  const one = advance(placing, placing.at + 1);
  assert.equal(parentOf(one.local, "apple_001").predicate, "heldBy");
  const two = advance(one, placing.at + 2);
  assert.equal(parentOf(two.local, "apple_001").predicate, "inside");
  assert.equal(parentOf(two.local, "apple_001").object, "bag");
});

test("T05: the selected breakfast plan consumes an apple at 07:03:11", () => {
  const before = previewBreakfastOperations(25390);
  assert.equal(before.running.endsAt, 25391);
  assert.equal(before.local.components.nutrition.apple_001.servings, 1);
  const beforeEffect = advanceWorldPhysics(before, 25391, breakfastClimate, source);
  closeTo(beforeEffect.local.components.body.milna.energy, 0.2956444444444444);
  const complete = advance(before, 25391);
  closeTo(complete.local.components.body.milna.energy, 0.5456444444444444);
  assert.equal(complete.local.entities.apple_001.exists, false);
  assert.equal(complete.local.components.nutrition.apple_001, undefined);
  assert.equal(parentOf(complete.local, "apple_001"), undefined);
  assert.deepEqual(complete.operationHistory.at(-1).fact, {
    kind: "consumed", targetId: "apple_001", amount: 1, taste: "sweet",
  });
  const direct = previewBreakfastOperations(25391);
  const directBody = direct.local.components.body.milna;
  for (const key of ["energy", "fatigue", "hydration", "health"]) {
    closeTo(directBody[key], complete.local.components.body.milna[key]);
  }
  closeTo(direct.local.environments.garden.wetness, complete.local.environments.garden.wetness);
  assert.deepEqual(direct.local.entities, complete.local.entities);
  assert.deepEqual(direct.local.relations, complete.local.relations);
  assert.deepEqual(direct.regionHistory, complete.regionHistory);
  assert.deepEqual(direct.operationHistory.map(({ changes, ...event }) => event),
    complete.operationHistory.map(({ changes, ...event }) => event));
  assert.deepEqual(advance(complete, 25391), complete);
});

test("T06: invalid amounts, non-edible entities and absent legacy hydration gain", () => {
  let state = positioned(world(), spatial("apple_001", "heldBy", actorId));
  for (const [index, amount] of [0, -1, NaN, Infinity, 2].entries()) {
    rejected(state, `invalid-${index}`, { ...consume, amount }, amount === 2 ? "insufficient" : "invalid");
  }
  const original = state.local.components.nutrition.apple_001;
  state.local.components.nutrition.apple_001 = { ...original, edible: false };
  rejected(state, "not-edible", consume, "not_edible");
  const { hydrationGain, ...legacy } = original;
  state.local.components.nutrition.apple_001 = legacy;
  const completed = run(state, "legacy", consume);
  closeTo(completed.local.components.body.milna.hydration, 0.8 - 0.03 * 180 / 3600);
});

test("T07: removal during consumption fails at completion without reversing elapsed laws", () => {
  const state = positioned(world(), spatial("apple_001", "heldBy", actorId));
  const started = startOperation(state, "eat", consume);
  const halfway = advance(started, state.at + 90);
  const removed = { ...halfway, local: removeEntity(halfway.local, "apple_001") };
  const failed = advance(removed, started.running.endsAt);
  assert.equal(failed.operationHistory.at(-1).status, "failed");
  assert.equal(failed.operationHistory.at(-1).reason, "missing");
  assert.ok(failed.operationHistory.every(event => event.status !== "completed"));
  closeTo(failed.local.components.body.milna.energy, 0.3 - 0.08 * 180 / 3600);
  const interrupted = interruptOperation(halfway);
  assert.equal(interrupted.local, halfway.local);
  assert.equal(interrupted.operationHistory.at(-1).reason, "interrupted");
  assert.equal(interrupted.local.components.nutrition.apple_001.servings, 1);
  assert.equal(startOperation(interrupted, "eat", consume), interrupted);
});

test("water uses the same consume operation, refills hydration only once and supports partial servings", () => {
  const state = positioned(beginExecution(openBreakfastWorld(source, "water")), spatial(actorId, "locatedIn", "kitchen"));
  state.local.components.body.milna.hydration = 0.5;
  const held = positioned(state, spatial("water_001", "heldBy", actorId));
  const drink = { ...consume, targetId: "water_001" };
  rejected(held, "water-too-much", { ...drink, amount: 4 }, "insufficient");
  const started = startOperation(held, "water-1", drink);
  const halfway = advance(started, started.at + 90);
  assert.equal(halfway.local.components.nutrition.water_001.servings, 3);
  closeTo(halfway.local.components.body.milna.hydration, 0.5 - 0.03 * 90 / 3600);
  const interrupted = interruptOperation(halfway);
  assert.equal(interrupted.local.components.nutrition.water_001.servings, 3);
  assert.equal(interrupted.local.components.body.milna.hydration, halfway.local.components.body.milna.hydration);
  const restored = JSON.parse(JSON.stringify(halfway));
  const finished = advance(restored, started.running.endsAt);
  assert.equal(finished.local.components.nutrition.water_001.servings, 2);
  closeTo(finished.local.components.body.milna.hydration, 0.7485);
  closeTo(finished.local.components.body.milna.energy, 0.296);
  assert.deepEqual(advance(finished, finished.at), finished);
  assert.equal(startOperation(finished, "water-1", drink), finished);
  const empty = run(finished, "water-2", { ...drink, amount: 2 });
  assert.equal(empty.local.entities.water_001.exists, false);
  assert.equal(empty.local.components.body.milna.hydration, 1);
  assert.equal(empty.local.components.nutrition.water_001, undefined);
  const preview = previewBreakfastOperations(25391, "water");
  assert.equal(preview.local.components.nutrition.water_001.servings, 2);
  assert.equal(preview.local.entities.apple_001.exists, true);
});

test("observe, read, rest and wait validate their context and durations", () => {
  let state = world();
  rejected(state, "distant", { kind: "observe", actorId, targetId: "apple_001" }, "not_reachable");
  const observed = run(state, "observe", { kind: "observe", actorId, targetId: "bedroom" });
  assert.equal(observed.at, state.at + 5);
  assert.deepEqual(observed.operationHistory.at(-1).changes, []);
  state.local.entities.book = { id: "book", exists: true, kind: "book" };
  state.local.components.information.book = { knowledgeSourceId: "sample-text" };
  state.local.knowledgeSources["sample-text"] = { public: true, claims: [
    { subjectId: "sample", predicate: "color", value: "blue" },
  ] };
  state = positioned(state, spatial("book", "locatedIn", "bedroom"));
  const read = run(state, "read", { kind: "read", actorId, targetId: "book" });
  assert.equal(read.at, state.at + 300);
  assert.deepEqual(read.operationHistory.at(-1).fact, {
    kind: "read", targetId: "book", knowledgeSourceId: "sample-text",
    claims: [{ subjectId: "sample", predicate: "color", value: "blue" }],
  });
  rejected(state, "long-wait", { kind: "wait", actorId, durationSec: 61 }, "invalid");
  rejected(state, "long-rest", { kind: "rest", actorId, durationSec: 1801 }, "invalid");
  const rested = run(state, "rest", { kind: "rest", actorId, durationSec: 1800 });
  assert.equal(rested.local.components.body.milna.fatigue, 0);
  closeTo(rested.local.components.body.milna.energy, 0.28);
  const waited = run(rested, "wait", { kind: "wait", actorId, durationSec: 60 });
  closeTo(waited.local.components.body.milna.energy, 0.28 - 0.08 / 60);
});
