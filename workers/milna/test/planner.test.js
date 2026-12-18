import assert from "node:assert/strict";
import { test } from "node:test";
import { previewBreakfastSubjective, openBreakfastWorld } from "../.build/test/application/breakfast-world.mjs";
import { planningStart, previewPlanning } from "../.build/test/application/planning-preview.mjs";
import { decayCognition, fulfillment, needs, valuationWeights, value } from "../.build/test/domain/cognition-state.mjs";
import { settleCommitments } from "../.build/test/domain/commitments.mjs";
import { shouldReplan, settleStep } from "../.build/test/domain/intention.mjs";
import { plan, searchLimits } from "../.build/test/domain/planner.mjs";
import { initialPrediction, predict } from "../.build/test/domain/planning-model.mjs";

const actorId = "milna";
const at = 25200;
const personality = { curiosity: 0.85, sociability: 0.75, sensitivity: 0.8, caution: 0.55, persistence: 0.7 };
const emotions = { joy: 0, sadness: 0, fear: 0, anger: 0, surprise: 0 };
const satisfaction = { exploration: 0.5, social: 0.5 };
const abilities = { speedMps: 1.2, capacityCount: 2, maxLoadG: 3000 };
const closeTo = (a, b) => assert.ok(Math.abs(a - b) <= 1e-9, `${a} ≠ ${b}`);
const inputFor = (subjective, commitments = []) => ({ subjective, commitments, personality, emotions, satisfaction, abilities });
const seeded = () => previewBreakfastSubjective(at).subjective;
const fact = (subjectId, predicate, value) => ({
  subjectId, predicate, value, agentId: actorId, observedAt: at, confidence: 0.95, source: "perception", freshness: "current",
});
const schedule = (locationId, startsAt = at) => ({
  id: "school", startsAt, endsAt: startsAt + 3600, locationId, purpose: "school", importance: 1, status: "pending",
});

test("T11: compute needs and shared value from state; hunger, fatigue and thirst change the selected goal", () => {
  const body = { energy: 0.3, fatigue: 0.12, hydration: 0.8, health: 1 };
  const metrics = fulfillment(body, satisfaction, 18, 0, 0, 0);
  for (const [key, expected] of Object.entries({ nutrition: 0.3, rest: 0.88, comfort: 0.56, safety: 0.8, exploration: 0.5, social: 0.5 })) {
    closeTo(metrics[key], expected);
  }
  closeTo(needs(metrics).nutrition, 0.7);
  const weights = valuationWeights(metrics, personality, emotions, false);
  closeTo(weights.nutrition, 1.4 * 0.95);
  closeTo(weights.rest, 1.2 * 0.37);
  closeTo(weights.comfort, (0.25 + 0.44) * 1.3);
  closeTo(value(metrics, weights), Object.keys(metrics).reduce((sum, key) => sum + metrics[key] * weights[key], 0) /
    Object.values(weights).reduce((sum, n) => sum + n, 0));
  const afraid = valuationWeights(metrics, personality, { ...emotions, fear: 1 }, false);
  closeTo(afraid.safety, weights.safety * 1.5);
  const school = valuationWeights(metrics, personality, emotions, true);
  closeTo(school.exploration, weights.exploration * 2);

  const hungry = previewPlanning("breakfast", 29000);
  assert.equal(hungry.decision.selected.goal.dimension, "nutrition");
  assert.ok(hungry.intention.plan.some(op => op.kind === "consume" && op.targetId === "apple_001"));
  assert.ok(hungry.subjective.ownBody.energy > 0.5);
  const selected = hungry.decision.selected;
  closeTo(selected.score, value(selected.expectedOutcome.metrics, hungry.decision.weights) -
    value(hungry.decision.metrics, hungry.decision.weights) - 0.002 * selected.durationSec / 60 -
    0.05 * (1 - selected.expectedOutcome.confidence));
  const tired = previewPlanning("rest", 29000);
  assert.equal(tired.decision.selected.goal.dimension, "rest");
  assert.equal(tired.decision.reason, "safety");
  assert.ok(tired.intention.plan.every(op => op.kind === "rest"));
  assert.ok(tired.subjective.ownBody.fatigue <= 0.90 + 1e-9);
  const thirsty = previewPlanning("water", 29000);
  assert.equal(thirsty.decision.selected.goal.dimension, "safety");
  assert.ok(thirsty.intention.plan.some(op => op.kind === "consume" && op.targetId === "water_001"));
  assert.ok(thirsty.subjective.ownBody.hydration > 0.4);
  const explorer = seeded();
  explorer.ownBody = { energy: 0.95, fatigue: 0.05, hydration: 0.95, health: 1 };
  const exploring = plan({ ...inputFor(explorer), satisfaction: { exploration: 0.1, social: 0.9 } });
  assert.equal(exploring.selected.goal.dimension, "exploration");
  assert.ok(exploring.selected.plan.some(op => op.kind === "move" || op.kind === "observe"));
});

test("T12: a different known kind can be eaten by the same planner and operations", () => {
  const subjective = seeded();
  subjective.facts = subjective.facts.map(entry => entry.subjectId === "apple_001"
    ? { ...entry, subjectId: "pear_001", value: entry.predicate === "kind" ? "pear" : entry.value } : entry);
  subjective.knownKinds = [
    ...subjective.knownKinds, { ...subjective.knownKinds.find(kind => kind.kind === "apple"), kind: "pear" },
  ];
  const result = plan(inputFor(subjective));
  assert.equal(result.selected.goal.dimension, "nutrition");
  assert.ok(result.selected.plan.some(op => op.kind === "consume" && op.targetId === "pear_001"));
  assert.ok(result.selected.plan.every(op => !("targetId" in op) || op.targetId !== "apple_001"));
  const unknown = structuredClone(subjective);
  unknown.knownKinds = unknown.knownKinds.filter(kind => kind.kind !== "pear");
  const noKnowledge = plan(inputFor(unknown));
  assert.ok(noKnowledge.selected.plan.every(op => op.kind !== "consume"));
});

test("T13: prediction is pure, bounded, and deterministic; no hidden world entities can enter a plan", () => {
  const actual = openBreakfastWorld({ kind: "climate" });
  const beforeWorld = structuredClone(actual);
  const subjective = seeded();
  const before = structuredClone(subjective);
  const input = inputFor(subjective);
  const state = initialPrediction(input);
  const snapshot = structuredClone(state);
  const op = { kind: "move", actorId, destinationId: "kitchen" };
  const first = predict(input, state, op);
  for (let i = 0; i < 1000; i++) assert.deepEqual(predict(input, state, op), first);
  assert.deepEqual(state, snapshot);
  assert.deepEqual(subjective, before);
  assert.deepEqual(actual, beforeWorld);
  assert.equal(predict(input, state, { kind: "grasp", actorId, targetId: "hidden_001" }), undefined);
  assert.deepEqual(plan(input), plan(input));
  const crowded = structuredClone(subjective);
  for (let index = 0; index < 40; index++) {
    const id = `fruit_${index}`;
    crowded.facts.push(fact(id, "kind", "apple"), fact(id, "existence", true), fact(id, "location", "space:bedroom"));
  }
  const crowdedBefore = structuredClone(crowded);
  const bounded = plan(inputFor(crowded));
  assert.equal(bounded.evaluations, searchLimits.evaluations);
  assert.ok(bounded.selected.plan.length <= searchLimits.depth);
  assert.ok(bounded.candidates.every(candidate => candidate.durationSec <= searchLimits.seconds &&
    candidate.plan.length <= searchLimits.depth));
  assert.deepEqual(crowded, crowdedBefore);

  // A public textbook is still unread after arriving where it can be seen.
  // Forecasts may value reading it but cannot produce any actual claims.
  const reading = seeded();
  reading.facts.push(fact("book", "kind", "book"), fact("book", "location", "space:kitchen"),
    fact("book", "information.present", true), fact("book", "information.public", true));
  const readingInput = inputFor(reading);
  const arrived = predict(readingInput, initialPrediction(readingInput), op);
  const read = predict(readingInput, arrived, { kind: "read", actorId, targetId: "book" });
  assert.ok(read.satisfaction.exploration > arrived.satisfaction.exploration);
  assert.deepEqual(read.facts, arrived.facts);
  const repeatedRead = predict(readingInput, read, { kind: "read", actorId, targetId: "book" });
  assert.ok(repeatedRead.satisfaction.exploration < read.satisfaction.exploration);
});

test("T14: a six-edge destination remains a partial intention under the depth-five bound", () => {
  const subjective = seeded();
  subjective.ownBody = { energy: 0.8, fatigue: 0.1, hydration: 0.8, health: 1 };
  subjective.facts = [fact(actorId, "location", "space:room0"),
    fact("room0", "environment.temperature", 20), fact("room0", "environment.wetness", 0)];
  subjective.knownConnections = Array.from({ length: 6 }, (_, i) => ({
    from: `room${i}`, to: `room${i + 1}`, distanceM: 12, confidence: 0.8, sourceRef: "test-map",
  }));
  const result = plan(inputFor(subjective, [schedule("room6")]));
  assert.equal(result.selected.goal.required, "schedule");
  assert.equal(result.selected.status, "partial");
  assert.ok(result.selected.plan.length <= 5);
  assert.ok(result.selected.progress > 0 && result.selected.progress < 1);
  assert.ok(!result.candidates.some(candidate => candidate.goal.required === "schedule" && candidate.status === "complete"));
  assert.deepEqual(result.unplannedCommitments, ["school"]);
});

test("T15: an active intention survives small preference changes and ignores repeated completion", () => {
  const started = previewPlanning("breakfast", planningStart("breakfast"));
  const running = started.intention;
  assert.equal(running.status, "running");
  assert.equal(running.stepStartedAt, at);
  assert.equal(shouldReplan(running, "unchanged", personality), false);
  assert.equal(shouldReplan(running, "improvement", personality, 0.02), false);
  assert.equal(shouldReplan(running, "improvement", personality, 0.08), true);
  assert.equal(shouldReplan(running, "urgent", personality), true);
  const advanced = previewPlanning("breakfast", at + 10);
  const completion = advanced.operations.find(event => event.status === "completed");
  const settled = settleStep(running, completion);
  assert.equal(settled.currentStep, 1);
  assert.equal(settleStep(settled, completion), settled);
  assert.equal(advanced.operations.filter(event => event.id === completion.id && event.status === "completed").length, 1);
});

test("schedule preparation uses known routes and completion of a meal can precede the next schedule decision", () => {
  const school = previewPlanning("school", 30000);
  assert.equal(school.decision.reason, "schedule");
  assert.equal(school.decision.selected.status, "complete");
  assert.equal(school.subjective.facts.find(entry => entry.subjectId === actorId && entry.predicate === "location").value, "space:school");
  assert.ok(school.at <= 29100);
  assert.notEqual(school.commitments[0].status, "completed");

  const eaten = previewPlanning("breakfast", 29000);
  const consume = eaten.operations.find(event => event.status === "completed" && event.operation.kind === "consume");
  assert.ok(consume);
  const subjective = structuredClone(eaten.subjective);
  const room = subjective.facts.find(entry => entry.subjectId === actorId && entry.predicate === "location").value.slice(6);
  subjective.knownConnections.push({ from: room, to: "school", distanceM: 12, confidence: 0.8, sourceRef: "test-map" });
  const next = plan(inputFor(subjective, [schedule("school", consume.at)]));
  assert.equal(next.reason, "schedule");
  assert.equal(next.selected.status, "complete");
  assert.ok(next.selected.plan.some(op => op.kind === "move" && op.destinationId === "school"));
  assert.equal(eaten.subjective.facts.find(entry => entry.subjectId === "apple_001" && entry.predicate === "existence").value, false);
});

test("T17: an unreachable schedule is missed only after its window and does not imply learning", () => {
  const subjective = seeded();
  subjective.knownConnections = [{ from: "bedroom", to: "school", distanceM: 12, traversable: false, confidence: 0.8, sourceRef: "test-map" }];
  const commitment = schedule("school");
  const decision = plan(inputFor(subjective, [commitment]));
  assert.ok(decision.unplannedCommitments.includes("school"));
  assert.ok(!decision.candidates.some(candidate => candidate.goal.required === "schedule" && candidate.status === "complete"));
  assert.equal(settleCommitments([commitment], at + 10, [])[0].status, "active");
  const missed = settleCommitments([commitment], commitment.endsAt, []);
  assert.equal(missed[0].status, "missed");
  assert.equal(missed[0].missedReason, "no_attendance");
  const attended = settleCommitments([commitment], commitment.endsAt, [{ kind: "arrival", at: at + 10, locationId: "school" }]);
  assert.equal(attended[0].status, "completed");
  assert.ok(!JSON.stringify(attended).includes("knowledge"));
});

test("cognition decay composes across time splits using the specified half lives", () => {
  const initial = { joy: 0.8, sadness: 0.6, fear: 0.4, anger: 0.2, surprise: 1 };
  const whole = decayCognition(initial, satisfaction, 3600);
  const half = decayCognition(initial, satisfaction, 1800);
  const split = decayCognition(half.emotions, half.satisfaction, 1800);
  closeTo(whole.emotions.joy, 0.4);
  closeTo(whole.emotions.fear, 0.1);
  for (const key of Object.keys(initial)) closeTo(whole.emotions[key], split.emotions[key]);
  closeTo(whole.satisfaction.exploration, 0.45);
  closeTo(whole.satisfaction.social, 0.47);
  closeTo(whole.satisfaction.exploration, split.satisfaction.exploration);
});


test("revisiting a known room does not repeatedly predict discovery", () => {
  const subjective = seeded();
  subjective.facts.push({ ...fact("kitchen", "environment.temperature", 18), freshness: "last_known" });
  const input = inputFor(subjective);
  const state = initialPrediction(input);
  const arrival = predict(input, state, { kind: "move", actorId, destinationId: "kitchen" });
  assert.ok(arrival.satisfaction.exploration < state.satisfaction.exploration);
});

test("scheduled sleep plans a bounded rest interval even at zero fatigue", () => {
  const subjective = seeded();
  subjective.ownBody = { energy: 0.8, fatigue: 0, hydration: 0.8, health: 1 };
  const sleep = { ...schedule("bedroom"), id: "sleep", purpose: "sleep", status: "active", endsAt: at + 120 };
  const decision = plan(inputFor(subjective, [sleep]));
  assert.equal(decision.selected.goal.commitmentId, "sleep");
  assert.deepEqual(decision.selected.plan, [{ kind: "rest", actorId, durationSec: 120 }]);
});
