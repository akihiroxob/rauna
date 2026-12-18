import assert from "node:assert/strict";
import { test } from "node:test";
import { applyExperience, evaluateObservation, evaluateOperation, openLearning, registerObservations } from "../.build/test/domain/experience-learning.mjs";

const rewards = { "taste:sweet": { reward: 0.85 }, "color:blue": { reward: 0.8 }, "contact:thorn": { reward: -0.8, danger: 1 } };
const initial = () => ({
  preferences: { "taste:sweet": 0.6, "color:blue": 0.4 },
  emotions: { joy: 0, sadness: 0, surprise: 0, fear: 0, anger: 0 },
  satisfaction: { exploration: 0, social: 0 }, learning: openLearning(),
});
function observation(predicate, value, confidence = 1, source = "perception") {
  return { activityId: predicate, record: { agentId: "milna", accepted: true, kind: "observed",
    fact: { subjectId: "item", predicate, value, source, confidence, observedAt: 100 } } };
}
function consume(id) {
  return { id, at: 100, status: "completed", operation: { kind: "consume", actorId: "milna", targetId: "item", amount: 1 } };
}
const close = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} != ${expected}`);

test("T18/T25: actual taste changes only its preference and the same experience cannot learn twice", () => {
  const state = initial();
  const registered = registerObservations(state.learning, [observation("nutrition.taste", "sweet")]);
  const expected = { expectedFacts: [{ subjectId: "item", predicate: "nutrition.taste", value: "sour" }] };
  const evaluation = evaluateOperation("milna", consume("first"), 90, "action-1", registered.observed, expected, rewards);
  const learned = applyExperience({ ...state, learning: registered.learning }, evaluation);
  close(learned.preferences["taste:sweet"], 0.65);
  close(learned.preferences["color:blue"], 0.4);
  close(learned.emotions.surprise, 0.3);
  close(learned.learning.stats["taste:sweet"].mean, 0.85);
  assert.equal(learned.learning.stats["taste:sweet"].count, 1);
  assert.equal(applyExperience(learned, evaluation), learned);
  assert.throws(() => applyExperience(learned, { ...evaluation, learning: 1 }), /collision/);
  const second = evaluateOperation("milna", consume("second"), 90, "action-2",
    registerObservations(learned.learning, [observation("nutrition.taste", "sweet")]).observed, null, rewards);
  assert.equal(applyExperience(learned, second).learning.stats["taste:sweet"].count, 2);
});

test("T19: visual color, actual contact and testimony have independent effects", () => {
  let state = initial();
  const registered = registerObservations(state.learning, [observation("appearance.color", "blue")]);
  state = applyExperience({ ...state, learning: registered.learning }, evaluateObservation(registered.observed[0], rewards));
  close(state.preferences["color:blue"], 0.48);
  close(state.satisfaction.exploration, 0.15);
  const repeated = registerObservations(state.learning, [observation("appearance.color", "blue")]);
  assert.equal(evaluateObservation(repeated.observed[0], rewards), undefined);
  const contact = registerObservations(state.learning, [observation("contact", "thorn")]);
  state = applyExperience({ ...state, learning: contact.learning }, evaluateObservation(contact.observed[0], rewards));
  close(state.preferences["contact:thorn"], -0.16);
  close(state.emotions.fear, 0.25);
  close(state.emotions.sadness, 0.2);
  close(state.preferences["color:blue"], 0.48);
  const testimony = registerObservations(initial().learning, [observation("appearance.color", "blue", 0.9, "testimony")]);
  assert.deepEqual(evaluateObservation(testimony.observed[0], rewards).experience.featureRewards, []);
});

test("reading a new claim is learning, and a failed operation never rewards an imagined taste", () => {
  const state = initial();
  const claim = observation("knowledge.fact", "new");
  claim.record.fact.sourceRef = "book";
  const observed = registerObservations(state.learning, [claim]);
  const read = { id: "read", at: 100, status: "completed", operation: { kind: "read", actorId: "milna", targetId: "book" } };
  const evaluation = evaluateOperation("milna", read, 90, "read-action", observed.observed, null, rewards);
  assert.equal(evaluation.learning, 1);
  assert.equal(evaluation.experience.valence, 0.6);
  assert.equal(evaluation.explorationGain, 0.15);
  const failed = evaluateOperation("milna", { ...consume("failed"), status: "failed", reason: "unavailable" }, 90, "failure",
    registerObservations(state.learning, [observation("nutrition.taste", "sweet")]).observed, null, rewards);
  assert.equal(failed.experience.valence, -0.3);
  assert.deepEqual(failed.experience.featureRewards, []);
});
