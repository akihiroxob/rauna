import assert from "node:assert/strict";
import { test } from "node:test";
import {
  breakfastClimate, openBreakfastBelief, openBreakfastWorld, previewBreakfastSubjective,
} from "../.build/test/application/breakfast-world.mjs";
import { advancePerceivedExecution, beginPerceivedExecution } from "../.build/test/application/perceived-execution.mjs";
import { openBelief, updateBelief } from "../.build/test/domain/belief.mjs";
import { withRelations } from "../.build/test/domain/local-world.mjs";
import { advanceExecution, beginExecution, startOperation } from "../.build/test/domain/operation-execution.mjs";
import { perceive } from "../.build/test/domain/perception.mjs";
import { subjectiveState } from "../.build/test/domain/subjective-state.mjs";

const actorId = "milna";
const source = { kind: "fixture", events: [{ at: 25267, weather: "rain" }] };
const spatial = (subject, predicate, object) => ({ group: "spatial", subject, predicate, object });
const fact = (belief, subjectId, predicate) =>
  belief.facts.find(fact => fact.subjectId === subjectId && fact.predicate === predicate);
const prior = { knownKinds: [], knownConnections: [], preferences: {} };
const closeTo = (a, b) => assert.ok(Math.abs(a - b) <= 1e-9, `${a} ≠ ${b}`);

function position(world, relation, at = world.at) {
  return { ...world, at, local: withRelations(world.local, [
    ...world.local.relations.filter(existing => existing.group !== "spatial" || existing.subject !== relation.subject),
    relation,
  ]) };
}

function operation(world, id, operation) {
  const started = startOperation(beginExecution(world), id, operation);
  assert.ok(started.running);
  return advanceExecution(started, started.running.endsAt, breakfastClimate, source);
}

test("T09: absent objects remain last seen until the original location is inspected", () => {
  let world = openBreakfastWorld(source);
  world.local.entities.book = { id: "book", kind: "book", label: "本", exists: true };
  world = position(world, spatial("book", "on", "desk_001"));
  world = position(world, spatial(actorId, "locatedIn", "kitchen"));
  let belief = perceive(world, openBelief(actorId));
  const lastSeen = fact(belief, "book", "location");
  assert.equal(lastSeen.value, "on:desk_001");
  world = position(world, spatial(actorId, "locatedIn", "bedroom"), world.at + 60);
  world = position(world, spatial("book", "locatedIn", "garden"));
  belief = perceive(world, belief);
  assert.deepEqual(fact(belief, "book", "location"), lastSeen);
  world = position(world, spatial(actorId, "locatedIn", "kitchen"), world.at + 60);
  belief = perceive(world, belief);
  assert.equal(fact(belief, "book", "location").value, null);
  assert.equal(fact(belief, "book", "existence").value, true);
  assert.equal(fact(belief, "book", "existence").observedAt, lastSeen.observedAt);
  const absence = belief.activities.find(record => record.kind === "absence");
  assert.equal(absence.fact.value, null);
  assert.equal(absence.subjectLabel, "本");
  assert.equal(absence.fact.locationId, "kitchen");
  const subjective = subjectiveState(belief, prior, world.at);
  assert.ok(!JSON.stringify(subjective).includes("garden"));
  assert.equal(fact(subjective, "book", "location").value, null);
  assert.equal(lastSeen.value, "on:desk_001");
});

test("a remembered closed container cannot be searched until it is open", () => {
  let world = openBreakfastWorld(source);
  world.local.entities.bag = { id: "bag", exists: true, kind: "bag" };
  world.local.components.container.bag = { isOpen: true, capacityCm3: 1000 };
  world = position(world, spatial("bag", "locatedIn", "kitchen"));
  world = position(world, spatial(actorId, "locatedIn", "kitchen"));
  world = position(world, spatial("apple_001", "inside", "bag"));
  let belief = perceive(world, openBelief(actorId));
  const lastSeen = fact(belief, "apple_001", "location");
  assert.equal(lastSeen.value, "inside:bag");

  world.local.components.container.bag = { isOpen: false, capacityCm3: 1000 };
  world = position(world, spatial("apple_001", "locatedIn", "garden"), world.at + 60);
  const closed = perceive(world, openBelief(actorId));
  assert.equal(fact(closed, "apple_001", "location"), undefined);
  belief = perceive(world, belief);
  assert.deepEqual(fact(belief, "apple_001", "location"), lastSeen);
  world.local.components.container.bag = { isOpen: true, capacityCm3: 1000 };
  world = { ...world, at: world.at + 60 };
  belief = perceive(world, belief);
  assert.equal(fact(belief, "apple_001", "location").value, null);
  assert.equal(fact(belief, "apple_001", "existence").value, true);
});

test("T10: appearance is visible, a kind's expected taste is separate, and actual taste follows consumption", () => {
  let world = openBreakfastWorld(source);
  world.local.components.nutrition.apple_001 = { ...world.local.components.nutrition.apple_001, taste: "sour" };
  world.local.entities.friend = { id: "friend", kind: "person", exists: true };
  world.local.components.body.friend = { energy: 0.92, fatigue: 0.1, hydration: 0.5, health: 1 };
  world = position(world, spatial("friend", "locatedIn", "kitchen"));
  world = position(world, spatial(actorId, "locatedIn", "kitchen"));
  let belief = perceive(world, openBreakfastBelief());
  const known = previewBreakfastSubjective(25200).subjective.knownKinds;
  const subjective = subjectiveState(belief, { ...prior, knownKinds: known }, world.at);
  assert.equal(fact(subjective, "apple_001", "appearance.color").value, "red");
  assert.equal(fact(subjective, "apple_001", "nutrition.taste"), undefined);
  assert.equal(fact(subjective, "apple_001", "nutrition.edible"), undefined);
  assert.equal(fact(subjective, "apple_001", "physical.massG"), undefined);
  assert.equal(fact(subjective, "friend", "body.energy"), undefined);
  assert.equal(subjective.knownKinds[0].expectations[0].value, "sweet");
  assert.ok(subjective.knownKinds[0].sourceRef);
  assert.ok(!JSON.stringify(subjective).includes('"sour"'));
  assert.ok(!JSON.stringify(belief.activities).includes('"sour"'));
  assert.equal(subjective.ownBody.energy, 0.3);

  const grasped = operation(world, "grasp", { kind: "grasp", actorId, targetId: "apple_001" });
  const movedAfterGrasp = position({
    ...grasped, local: { ...grasped.local, components: {
      ...grasped.local.components, physical: {
        ...grasped.local.components.physical,
        apple_001: { ...grasped.local.components.physical.apple_001, massG: 999 },
      },
    } },
  }, spatial("apple_001", "locatedIn", "garden"));
  const fromResult = perceive(movedAfterGrasp, belief, { completion: grasped.operationHistory.at(-1) });
  assert.equal(fact(fromResult, "apple_001", "physical.massG").value, 180);
  assert.equal(fact(fromResult, "apple_001", "location").value, null);
  belief = perceive(grasped, belief, { completion: grasped.operationHistory.at(-1) });
  assert.equal(fact(belief, "apple_001", "physical.massG").value, 180);
  assert.equal(fact(belief, "apple_001", "nutrition.taste"), undefined);
  const consumed = operation(grasped, "consume", { kind: "consume", actorId, targetId: "apple_001", amount: 1 });
  belief = perceive(consumed, belief, { completion: consumed.operationHistory.at(-1) });
  assert.equal(fact(belief, "apple_001", "nutrition.taste").value, "sour");
  assert.equal(fact(belief, "apple_001", "existence").value, false);
  assert.equal(fact(belief, "apple_001", "location").value, null);
  assert.ok(belief.activities.some(record => record.causeOperationId === "consume" && record.fact.value === "sour"));
  const repeated = perceive(consumed, belief, { completion: consumed.operationHistory.at(-1) });
  assert.deepEqual(repeated, belief);
});

test("weather requires a window or outdoor view, and sleep continues body sensing only", () => {
  let world = openBreakfastWorld(source);
  let belief = perceive(world, openBelief(actorId));
  const cloudy = fact(belief, "town", "environment.weather");
  assert.equal(cloudy.value, "cloudy");
  world = position(world, spatial(actorId, "locatedIn", "kitchen"), 25267);
  world = { ...world, region: { ...world.region, weather: "rain", occurredAt: world.at } };
  belief = perceive(world, belief);
  assert.deepEqual(fact(belief, "town", "environment.weather"), cloudy);
  assert.equal(fact(subjectiveState(belief, prior, world.at), "town", "environment.weather").freshness, "last_known");
  assert.equal(fact(belief, "kitchen", "environment.temperature").value, 18);
  world = position(world, spatial(actorId, "locatedIn", "garden"), world.at + 60);
  world.local.components.body.milna.hydration = 0.75;
  belief = perceive(world, belief, { asleep: true });
  assert.deepEqual(fact(belief, "town", "environment.weather"), cloudy);
  assert.equal(fact(belief, actorId, "body.hydration").value, 0.75);
  assert.equal(fact(belief, "garden", "environment.temperature"), undefined);
  belief = perceive(world, belief);
  assert.equal(fact(belief, "town", "environment.weather").value, "rain");
});

test("Belief keeps direct evidence over conflicting testimony, accepts fresh direct evidence and marks stale locations", () => {
  const observation = (at, value, source = "perception", confidence = 0.95) => ({
    observation: { subjectId: "book", predicate: "location", value, observedAt: at, source, confidence },
  });
  const original = updateBelief(openBelief(actorId), [observation(25200, "space:kitchen")]);
  const testimony = updateBelief(original, [observation(25260, "space:garden", "testimony", 0.7)]);
  assert.deepEqual(testimony.facts, original.facts);
  assert.equal(testimony.activities.at(-1).accepted, false);
  assert.equal(testimony.activities.at(-1).fact.source, "testimony");
  const confirmed = updateBelief(testimony, [observation(25320, "space:garden")]);
  assert.equal(fact(confirmed, "book", "location").value, "space:garden");
  const repeated = updateBelief(confirmed, [observation(25380, "space:garden")]);
  assert.equal(fact(repeated, "book", "location").confidence, 0.95);
  assert.equal(repeated.activities.length, confirmed.activities.length);
  assert.equal(fact(subjectiveState(repeated, prior, 25380 + 21600), "book", "location").freshness, "current");
  assert.equal(fact(subjectiveState(repeated, prior, 25380 + 21601), "book", "location").freshness, "last_known");
  assert.equal(fact(subjectiveState(repeated, prior, 25300), "book", "location"), undefined);
  assert.throws(() => updateBelief(repeated, [observation(25400, "garden")]), /Invalid location/);
});

test("body history records cumulative change, safety threshold crossings and a new day's first observation", () => {
  const energy = (at, value) => ({
    observation: { subjectId: actorId, predicate: "body.energy", value, observedAt: at, source: "perception", confidence: 0.95 },
  });
  let belief = updateBelief(openBelief(actorId), [energy(25200, 0.3)]);
  belief = updateBelief(belief, [energy(25260, 0.25)]);
  assert.equal(belief.activities.length, 1);
  assert.equal(fact(belief, actorId, "body.energy").value, 0.25);
  belief = updateBelief(belief, [energy(25320, 0.2)]);
  assert.equal(belief.activities.length, 2);
  belief = updateBelief(belief, [energy(25380, 0.09)]);
  assert.equal(belief.activities.length, 3);
  belief = updateBelief(belief, [energy(25440, 0.11)]);
  assert.equal(belief.activities.length, 4);
  belief = updateBelief(belief, [energy(86400, 0.11)]);
  assert.equal(belief.activities.length, 5);
  assert.equal(belief.activities[0].fact.value, 0.3);
  assert.throws(() => updateBelief(belief, [energy(86460, 1.1)]), /Invalid normalized/);
});

test("reading makes only the defined educational claims available with their source", () => {
  let world = openBreakfastWorld(source);
  world.local.entities.book = { id: "book", label: "図鑑", exists: true, kind: "book" };
  world.local.components.information.book = { knowledgeSourceId: "lesson" };
  world.local.knowledgeSources.lesson = { public: true, claims: [
    { subjectId: "kind:flower", predicate: "example.color", value: "blue" },
  ] };
  world = position(world, spatial("book", "locatedIn", "bedroom"));
  const before = perceive(world, openBelief(actorId));
  assert.equal(fact(before, "kind:flower", "example.color"), undefined);
  const read = operation(world, "read", { kind: "read", actorId, targetId: "book" });
  const after = perceive(read, before, { completion: read.operationHistory.at(-1) });
  const claim = fact(after, "kind:flower", "example.color");
  assert.equal(claim.value, "blue");
  assert.equal(claim.confidence, 0.9);
  assert.equal(claim.sourceRef, "lesson");
});

test("perception samples minutes and real events but skips arbitrary checkpoint targets", () => {
  const initial = beginPerceivedExecution(beginExecution(openBreakfastWorld(source)), openBelief(actorId));
  const advance = (state, target) => advancePerceivedExecution(state, target, breakfastClimate, source);
  const artificial = advance(initial, 25230);
  assert.equal(artificial.belief, initial.belief);
  assert.ok(artificial.execution.local.components.body.milna.energy < initial.execution.local.components.body.milna.energy);
  const minute = advance(artificial, 25260);
  assert.equal(fact(minute.belief, actorId, "body.energy").observedAt, 25260);
  const rainy = advance(minute, 25267);
  assert.equal(fact(rainy.belief, "town", "environment.weather").value, "rain");
  assert.equal(fact(rainy.belief, "town", "environment.weather").observedAt, 25267);
  const after = advance(rainy, 25268);
  assert.equal(after.belief, rainy.belief);
  const direct = advance(initial, 25268);
  for (const [index, observed] of direct.belief.facts.entries()) {
    const other = after.belief.facts[index];
    const { value, ...metadata } = observed;
    const { value: splitValue, ...splitMetadata } = other;
    assert.deepEqual(metadata, splitMetadata);
    if (typeof value === "number") closeTo(value, splitValue);
    else assert.equal(value, splitValue);
  }
  assert.deepEqual(direct.belief.activities, after.belief.activities);
});
