import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { holidayAt, plannedAt, schoolBreakAt } from "../.build/test/config/shared-plan.mjs";
import { milnaKnowledge } from "../.build/test/config/early-memories.mjs";
import { deviceRuntimeSeed } from "../.build/test/application/runtime-config.mjs";
import { initializeRuntime, advanceRuntime } from "../.build/test/application/simulation-runtime.mjs";
import { scheduledSituation } from "../.build/test/application/scheduled-life.mjs";
import { spaceOf } from "../.build/test/domain/local-world.mjs";
import { repository } from "../scripts/local-runtime-store.mjs";
import { driveRuntime } from "../.build/test/infrastructure/runtime-driver.mjs";
import { modelRuntimeConversation } from "../.build/test/application/runtime-model.mjs";

const fixtures = JSON.parse(readFileSync(new URL("../../../tests/fixtures/milna-plan.json", import.meta.url), "utf8"));
const day = 86400;

test("the Worker resolves all shared device schedule fixtures", () => {
  assert.equal(fixtures.length, 29);
  for (const item of fixtures) {
    const { day, event } = plannedAt(item.worldSeconds);
    // The shared plan names the classroom without a grade; every fixture is in the 2460 school year.
    const place = item.place === "school/classroom" ? "school-1f/grade-2" : item.place;
    assert.deepEqual([day, event.id, event.place, event.wear], [item.day, item.event, place, item.wear], item.japan);
    const room = event.id === "bedtime" ? "sleeping" : event.place === "home-2f/milna" ? "present" : "empty";
    assert.equal(room, item.room, item.japan);
  }
});

test("two weeks of scheduled operations follow the shared plan through SQLite", { timeout: 180000 }, t => {
  const db = new DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys=ON");
  t.after(() => db.close());
  const store = repository(db);
  const worldId = "milna-runtime-demo";
  const from = (Date.parse("2026-12-07T00:00:00+09:00") - Date.UTC(2025,11,31,15)) / 1000;
  const initial = initializeRuntime(from, deviceRuntimeSeed());
  store.commit(worldId, null, initial.config, initial.state, from, "seed", Date.now(), 1, 0);
  let stored = store.open(worldId, Date.now());
  let state = stored.state;
  let events = 0;
  const counts = {};
  const minima = { energy: 1, hydration: 1 };
  const days = 14;
  for (let at = from; at < from + days * day; at += 60) {
    if (state.execution.at < at) {
      const advanced = advanceRuntime(state, stored.config, at, { maxEvents: 128 });
      assert.equal(advanced.state.execution.at, at);
      state = advanced.state;
      events += advanced.processedEvents;
    }
    const body = state.execution.local.components.body.milna;
    for (const key of Object.keys(minima)) minima[key] = Math.min(minima[key], body[key]);
    const plan = plannedAt(at, stored.config.dailyPlan);
    const actual = spaceOf(state.execution.local, "milna");
    const category = schoolBreakAt(at) ? "break" : plan.day.startsWith("milna_school_day") ? "school" : "weekend";
    const group = counts[category] ??= { total: 0, matched: 0, microphone: 0, micMatched: 0, wearMatched: 0, reasons: {} };
    group.total++;
    if (state.scheduledWear === plan.event.wear) group.wearMatched++;
    if (actual === plan.event.place) group.matched++;
    else {
      const reason = state.execution.running?.operation.kind === "move" ? "moving" :
        plan.event.to || plan.event.id.startsWith("leave-") || plan.event.id === "way-home" ? "arrived-during-travel" : "other";
      group.reasons[reason] = (group.reasons[reason] ?? 0) + 1;
    }
    if (plan.event.place === "home-2f/milna" && plan.event.id !== "bedtime") {
      group.microphone++;
      if (actual === plan.event.place) group.micMatched++;
    }
    if (at > from && (at - from) % 1800 === 0) {
      store.commit(worldId, stored.checkpoint.commitId, stored.config, state, at, "batch", Date.now(), events, 0);
      stored = store.open(worldId, Date.now());
      state = stored.state;
      events = 0;
    }
  }
  const end = from + days * day;
  const advanced = advanceRuntime(state, stored.config, end, { maxEvents: 128 });
  store.commit(worldId, stored.checkpoint.commitId, stored.config, advanced.state, end, "batch", Date.now(), events + advanced.processedEvents, 0);
  const final = store.open(worldId, Date.now());
  assert.equal(final.checkpoint.simulatedTo, end);
  assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
  const dishes = db.prepare("SELECT target_id,occurred_at, json_extract(payload_json,'$.targetLabel') AS label FROM agent_activities WHERE kind='consume' AND json_extract(payload_json,'$.status')='completed'").all();
  const meals = new Set(dishes.map(dish => dish.target_id.split("_")[1])).size;
  assert.equal(meals, days * 4);
  assert.ok(dishes.some(dish => dish.label === "木の実の焼き菓子"));
  for (const dish of dishes) {
    const start = Number(dish.target_id.split("_")[1]);
    const planned = plannedAt(start, stored.config.dailyPlan);
    assert.equal(planned.startsAt, start);
    assert.ok(dish.occurred_at >= start && dish.occurred_at < planned.endsAt);
  }
  for (const group of Object.values(counts)) {
    assert.ok(group.matched / group.total > .90, JSON.stringify(counts));
    assert.ok(group.micMatched / group.microphone > .95, JSON.stringify(counts));
  }
  assert.ok(scheduledSituation(final.state, final.config).wear);
  console.log("Shared plan comparison", JSON.stringify({ counts, minima, meals, dishes: dishes.length, menuNames: [...new Set(dishes.map(dish => dish.label))].sort(), cursor: end }));
});

test("current situation is grounded in execution and past meals are completed dishes only", async t => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  const store = repository(db);
  const worldId = "milna-runtime-demo";
  const from = (Date.parse("2026-12-07T00:00:00+09:00") - Date.UTC(2025,11,31,15)) / 1000;
  const initial = initializeRuntime(from, deviceRuntimeSeed());
  store.commit(worldId, null, initial.config, initial.state, from, "seed", Date.now(), 1, 0);
  const at = from + 15*3600 + 41*60;
  let stored = store.open(worldId, Date.now());
  while (stored.checkpoint.simulatedTo < at) {
    const next = advanceRuntime(stored.state, stored.config, at);
    store.commit(worldId, stored.checkpoint.commitId, stored.config, next.state, at, "batch", Date.now(), next.processedEvents, 0);
    stored = store.open(worldId, Date.now());
  }
  const deviceId = randomUUID(), conversationId = randomUUID();
  for (const [question, intent, predicate, expected] of [
    ["今なにしてるの？", "currentActivity", "activity", /宿題/],
    ["どこにいるの？", "currentLocation", "location", /ミルナの部屋/],
    ["何を着てるの？", "currentWear", "wear", /部屋着/],
  ]) {
    const now = Date.now();
    const stamp = now.toString(16).padStart(12, "0");
    const requestId = stamp.slice(0,8) + "-" + stamp.slice(8) + "-7" + randomUUID().slice(15);
    const input = { deviceId, conversationId, requestId, text: question };
    store.acceptConversation(worldId, input, at, now);
    const adapter = modelRuntimeConversation({ provider: "ollama", model: "fixture", async complete(request) {
      const fact = request.payload.current.find(item => item.predicate === predicate);
      assert.ok(fact);
      assert.equal(request.payload.activities, undefined);
      return { output: { mode: "reply", intent, period: "today", text: "架空の返答", usedFactIds: [fact.id], claims: [], memoryQueries: [] }, inputTokens: 1, outputTokens: 1 };
    } });
    await driveRuntime(store, worldId, at, "conversation", adapter);
    const result = store.conversationResult(deviceId, requestId);
    assert.equal(result.status, "completed");
    assert.match(result.reply.text, expected);
    assert.ok(result.reply.usedFactIds.some(id => id.startsWith(`current:${at}:`)));
  }

  // Only the records that each question needs reach the model.
  const asked = async (text, intent, period = "today") => {
    const now = Date.now(), stamp = now.toString(16).padStart(12, "0");
    const requestId = stamp.slice(0,8) + "-" + stamp.slice(8) + "-7" + randomUUID().slice(15);
    store.acceptConversation(worldId, { deviceId, conversationId, requestId, text }, at, now);
    const payloads = [];
    await driveRuntime(store, worldId, at, "conversation", modelRuntimeConversation({ provider: "ollama", model: "fixture", async complete({ payload }) {
      payloads.push(payload);
      return { output: { intent, period, text: "そうだよ", ask: "", usedFactIds: [], claims: [], memoryQueries: [] }, inputTokens: 1, outputTokens: 1 };
    } }));
    return payloads;
  };
  const [chat, ...none] = await asked("いい天気だね", "social");
  assert.equal(none.length, 0);
  for (const key of ["activities", "beliefs", "known", "memories"]) assert.equal(chat[key], undefined, key);
  const meal = (await asked("今日は何を食べたの？", "meal"))[1].activities;
  assert.ok(meal.some(item => item.label === "パン"));
  assert.ok(!meal.some(item => item.label === "肉と庭の野菜のスープ"));
  assert.ok(meal.every(item => item.day === 0 && ["consume", "operation_result"].includes(item.kind)));
  const day = (await asked("今日は何をしたの？", "activity"))[1];
  assert.ok(day.activities.some(item => item.kind === "routine"));
  assert.ok(!day.activities.some(item => ["move", "grasp", "place", "rest", "weather"].includes(item.kind)));
  for (const key of ["profile", "known", "current", "state", "memories"]) assert.equal(day[key], undefined, key);
});

test("schools close on public holidays", () => {
  // Day index 284 of 2026 is the 15th of the tenth month, the harvest festival.
  const festival = 284 * day + 10 * 3600;
  assert.equal(holidayAt(festival), "収穫祭");
  assert.equal(holidayAt(festival + day), "収穫祭");
  assert.equal(holidayAt(festival + 2 * day), undefined);
  assert.equal(schoolBreakAt(festival), true);
  assert.equal(plannedAt(festival).day, "milna_home_rest_day");
  const known = text => milnaKnowledge(festival).find(item => item.startsWith(text));
  assert.match(known("今日は"), /10月15日、.+の日。収穫祭でお休みなの/);
  assert.match(known("祝日は"), /建国の日（6月10日）.*収穫祭（10月15日から16日）/);
});
