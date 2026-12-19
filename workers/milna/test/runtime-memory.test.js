import assert from "node:assert/strict";
import { test } from "node:test";
import { experienceExpiry, importanceOf, normalizeTags, rankMemories, rememberKnowledge } from "../.build/test/domain/runtime-memory.mjs";

const day = 86400;
test("T20: importance thresholds use world days, and expiry is exclusive", () => {
  const at = day + 123;
  assert.equal(experienceExpiry(.099, at), undefined);
  assert.equal(experienceExpiry(.1, at), 2 * day);
  assert.equal(experienceExpiry(.25, at), at + 7 * day);
  assert.equal(experienceExpiry(.5, at), at + 30 * day);
  assert.equal(experienceExpiry(.8, at), null);
  assert.equal(importanceOf(0, 0, .5, 0), .1);
  const memory = rememberKnowledge("milna", { type: "knowledge", subject: "subject", predicate: "fact",
    value: "value", confidence: .7, source: "testimony", acquiredAt: at, learnedFrom: "person", sourceIds: ["message"] }, .1);
  assert.equal(rankMemories([memory], "milna", { subject: "subject" }, memory.expiresAt - 1).length, 1);
  assert.equal(rankMemories([memory], "milna", { subject: "subject" }, memory.expiresAt).length, 0);
});

test("recall applies agent, tag or subject, type, time, expiry, score and deterministic limits", () => {
  const now = 40 * day;
  const records = Array.from({ length: 110 }, (_, index) => rememberKnowledge("milna", {
    type: "knowledge", subject: "subject", predicate: "fact", value: index, confidence: .7, source: "testimony",
    acquiredAt: now - index, learnedFrom: "person", sourceIds: [String(index)],
  }, .5));
  const expired = { ...records[0], id: "expired", expiresAt: now };
  const foreign = { ...records[0], id: "foreign", agentId: "other" };
  const result = rankMemories([...records.reverse(), expired, foreign], "milna", { tags: ["KNOWLEDGE"], type: "knowledge" }, now);
  assert.equal(result.length, 8);
  assert.deepEqual(result.map(item => item.content.value), [0, 1, 2, 3, 4, 5, 6, 7]);
  assert.deepEqual(rankMemories(records, "milna", { tags: ["unmatched"], subject: "subject", from: now - 1, to: now }, now).map(item => item.content.value), [1]);
  assert.deepEqual(normalizeTags([" BLUE ", "blue", "e\u0301", "é"]), ["blue", "é"]);
});
