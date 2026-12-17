import assert from "node:assert/strict";
import { test } from "node:test";
import { classifyWithWorkersAi } from "../.build/test/infrastructure/workers-ai.mjs";

test("extracts a supported intent from Workers AI structured output", async () => {
  const ai = { async run(model, input) {
    assert.equal(model, "test-model");
    assert.equal(input.response_format.type, "json_schema");
    assert.equal(input.messages.at(-1).content, "今朝のメニューを教えて");
    return { response: { intent: "breakfast" } };
  } };
  assert.equal(await classifyWithWorkersAi(ai, "test-model", "今朝のメニューを教えて"), "breakfast");
});

test("invalid JSON, invented actions, and extra generated text fall back safely", async () => {
  for (const response of [
    "{invalid", { intent: "change-world" },
    { intent: "today", text: "プールへ行ったよ" },
    { text: "学校へ行ったよ" },
  ]) {
    const ai = { async run() { return { response }; } };
    assert.equal(await classifyWithWorkersAi(ai, "test-model", "今日は？"), "other");
  }
});

test("timeout and model errors fall back to the unsupported intent", async () => {
  const failing = { async run() { throw new Error("model unavailable"); } };
  const hanging = { run() { return new Promise(() => {}); } };
  assert.equal(await classifyWithWorkersAi(failing, "test-model", "朝ごはんは？", 20), "other");
  assert.equal(await classifyWithWorkersAi(hanging, "test-model", "朝ごはんは？", 20), "other");
});
