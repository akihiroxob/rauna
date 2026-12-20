import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { runtimeSeed } from "../.build/test/application/runtime-config.mjs";
import { advanceRuntime, initializeRuntime, resumeConversationBoundary, runtimeBudget } from "../.build/test/application/simulation-runtime.mjs";
import { scriptedRuntimeConversation, validatedReply } from "../.build/test/application/runtime-conversation.mjs";
import { modelRuntimeConversation } from "../.build/test/application/runtime-model.mjs";
import { workersAiStructured } from "../.build/test/infrastructure/structured-model.mjs";
import { driveRuntime } from "../.build/test/infrastructure/runtime-driver.mjs";
import { repository, repositoryStorage } from "../scripts/local-runtime-store.mjs";
import { withRelations } from "../.build/test/domain/local-world.mjs";
import { startOperation } from "../.build/test/domain/operation-execution.mjs";
import { openMemory, startSkillTrace } from "../.build/test/application/runtime-memory.mjs";
import { correctKnowledge, expireHistory, reinforceSharedMemory, saveMemory } from "../.build/test/infrastructure/runtime-memory-storage.mjs";
import { rememberKnowledge } from "../.build/test/domain/runtime-memory.mjs";
import { openLearning } from "../.build/test/domain/experience-learning.mjs";
import { markStepStarted, stepId } from "../.build/test/domain/intention.mjs";

const worldId = "milna-runtime-demo";
const start = 25200;
const day = 86400;
const now = 123456789;
const closeTo = (a, b) => assert.ok(Math.abs(a - b) <= 1e-9, `${a} ≠ ${b}`);

function fresh(t) {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  return { db, store: repository(db) };
}

function advance(store, target, maxEvents = runtimeBudget.events) {
  const stored = store.open(worldId, now);
  const requested = Math.max(stored.checkpoint.requestedTarget, target);
  if (stored.checkpoint.simulatedTo >= requested) return stored;
  const result = advanceRuntime(stored.state, stored.config, requested, { maxEvents });
  assert.ok(result.state.execution.at > stored.checkpoint.simulatedTo);
  store.commit(worldId, stored.checkpoint.commitId, stored.config, result.state, requested, "batch", now, result.processedEvents, 0);
  return store.open(worldId, now);
}

function reach(store, target) {
  let result = store.open(worldId, now);
  while (result.checkpoint.simulatedTo < target) result = advance(store, target);
  return result;
}

function equalSemantic(left, right, path = "") {
  if (typeof left === "number" && typeof right === "number") {
    assert.ok(Math.abs(left - right) <= 1e-9, `${path}: ${left} ≠ ${right}`);
  } else if (left && right && typeof left === "object" && typeof right === "object") {
    assert.equal(Array.isArray(left), Array.isArray(right), path);
    assert.deepEqual(Object.keys(left).sort(), Object.keys(right).sort(), path);
    for (const key of Object.keys(left)) equalSemantic(left[key], right[key], `${path}.${key}`);
  } else {
    assert.equal(left, right, path);
  }
}

function semantic(db, stored) {
  const { execution, belief, learning, ...rest } = stored.state;
  const sorted = (list, key) => [...list].sort((a, b) => key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0);
  const local = { ...execution.local,
    connections: sorted(execution.local.connections, item => `${item.from}:${item.to}`),
    relations: sorted(execution.local.relations, item => `${item.subject}:${item.group}:${item.predicate}:${item.object}`),
  };
  return {
    at: execution.at, rng: execution.rngState, region: execution.region,
    local, running: execution.running, facts: sorted(belief.facts, item => `${item.subjectId}:${item.predicate}`),
    ...rest,
    memories: db.prepare("SELECT id,type,content_json,importance,occurred_at,created_at,updated_at,expires_at FROM memories ORDER BY id").all()
      .map(({ content_json, ...row }) => ({ ...row, content: JSON.parse(content_json) })),
    tags: db.prepare("SELECT * FROM memory_tags ORDER BY memory_id,tag").all(),
    learning: { stats: learning.stats, receiptIds: Object.keys(learning.receipts).sort(), seen: [...learning.seen].sort() },
    history: db.prepare("SELECT id,occurred_at,state_type,state_key,before_value,after_value,activity_id FROM agent_state_history ORDER BY id").all(),
    weather: db.prepare("SELECT region_id,occurred_at,weather,temperature_c,magic_density,next_weather_at FROM world_region_states ORDER BY occurred_at").all(),
    suppliesHistory: db.prepare("SELECT entity_id,occurred_at,servings FROM runtime_supplies ORDER BY occurred_at,entity_id").all(),
    activities: db.prepare("SELECT id,occurred_at,sequence,type,kind,payload_json,details_json FROM agent_activities ORDER BY occurred_at,sequence").all()
      .map(({ payload_json, details_json, ...row }) => ({ ...row, payload: JSON.parse(payload_json), details: details_json === null ? null : JSON.parse(details_json) })),
  };
}

test("T27: one day, half-hour calls and irregular calls produce the same persisted simulation", { timeout: 120000 }, t => {
  const one = fresh(t);
  const half = fresh(t);
  const irregular = fresh(t);
  const target = start + day;
  const result = reach(one.store, target);
  for (let time = start + 1800; time <= target; time += 1800) reach(half.store, time);
  for (let time = start + 37, index = 0; time < target; time += [137, 1903, 5316, 67, 3001][index++ % 5]) reach(irregular.store, time);
  const split = reach(half.store, target);
  const uneven = reach(irregular.store, target);
  const expected = semantic(one.db, result);
  equalSemantic(expected, semantic(half.db, split));
  equalSemantic(expected, semantic(irregular.db, uneven));
  assert.ok(expected.activities.some(record => record.kind === "consume" && record.payload.status === "completed"));
  assert.ok(expected.weather.length > 1);
  assert.ok(one.db.prepare("SELECT count(*) AS count FROM agent_activities WHERE type='experience'").get().count > 0);
  assert.ok(expected.history.length > 0);
  assert.ok(expected.memories.some(memory => memory.type === "experience"));
  const summary = expected.activities.find(record => record.type === "summary");
  assert.ok(summary && summary.payload.facts.length <= 10 && summary.payload.facts.length > 0);
  assert.ok(summary.payload.facts.every(fact => fact.occurredAt >= summary.payload.from && fact.occurredAt < summary.payload.to));
});

test("T28: an artificial checkpoint changes only continuous state, not events or decisions", t => {
  const { store, db } = fresh(t);
  const first = store.open(worldId, now);
  const count = db.prepare("SELECT count(*) AS count FROM agent_activities").get().count;
  const mid = advance(store, start + 3);
  assert.equal(mid.checkpoint.simulatedTo, start + 3);
  assert.equal(mid.checkpoint.rngState, first.checkpoint.rngState);
  assert.deepEqual(mid.state.intention, first.state.intention);
  assert.deepEqual(mid.state.belief.facts, first.state.belief.facts);
  assert.ok(mid.state.execution.local.components.body.milna.energy < first.state.execution.local.components.body.milna.energy);
  assert.equal(db.prepare("SELECT count(*) AS count FROM agent_activities").get().count, count);
});

test("T01/T29: schema and seed are idempotent, duplicate and backwards targets do not commit", t => {
  const { store, db } = fresh(t);
  const initial = store.open(worldId, now);
  assert.equal(db.prepare("SELECT count(*) AS count FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%'").get().count, 44);
  assert.equal(store.open(worldId, now).checkpoint.commitId, initial.checkpoint.commitId);
  assert.equal(db.prepare("SELECT count(*) AS count FROM runtime_configuration").get().count, 1);
  assert.equal(db.prepare("SELECT hydration_gain FROM component_nutrition_states WHERE entity_id='water_001'").get().hydration_gain, 0.25);
  const reached = reach(store, start + 250);
  const activities = db.prepare("SELECT count(*) AS count FROM agent_activities").get().count;
  const repeated = advance(store, start + 250);
  assert.equal(repeated.checkpoint.commitId, reached.checkpoint.commitId);
  assert.equal(advance(store, start + 100).checkpoint.commitId, reached.checkpoint.commitId);
  assert.equal(db.prepare("SELECT count(*) AS count FROM agent_activities").get().count, activities);
  assert.equal(db.prepare("SELECT count(*) AS count FROM runtime_supplies").get().count, 2);
});

function seedCrossing(store, operation, startsAt, simultaneousSchool = false, goal = null) {
  const { config, state } = initializeRuntime();
  let local = state.execution.local;
  if (operation.kind === "consume") local = withRelations(local, [
    ...local.relations.filter(item => item.subject !== "apple_001"),
    { group: "spatial", subject: "apple_001", predicate: "heldBy", object: "milna" },
  ]);
  if (operation.kind === "read") {
    const claims = [
      { subjectId: "kind:flower", predicate: "example.color", value: "blue", basic: true },
      { subjectId: "kind:flower", predicate: "example.shape", value: "round" },
    ];
    config.knowledgeSources = { lesson: { public: true, claims } };
    local = withRelations({ ...local, knowledgeSources: config.knowledgeSources,
      entities: { ...local.entities, book: { id: "book", label: "図鑑", exists: true, kind: "book" } },
      components: { ...local.components, information: { book: { knowledgeSourceId: "lesson" } } },
    }, [...local.relations, { group: "spatial", subject: "book", predicate: "locatedIn", object: "bedroom" }]);
  }
  let intention = {
    id: `fixture:${startsAt}`, goal, plan: [operation], currentStep: 0, startedAt: startsAt,
    stepStartedAt: null, stepEndsAt: null, status: "running", selection: "wait", expectedOutcome: null,
  };
  const execution = startOperation({ ...state.execution, local, at: startsAt, running: null, operationHistory: [] }, stepId(intention), operation);
  intention = markStepStarted(intention, execution.running);
  const event = execution.operationHistory.at(-1);
  const commitments = simultaneousSchool ? [{
    id: "fixture-school", startsAt: execution.running.endsAt, endsAt: execution.running.endsAt + 3600,
    purpose: "school", importance: 1, locationId: "school", status: "pending",
  }] : state.commitments;
  const traced = startSkillTrace({ ...state, memory: openMemory() }, intention);
  store.commit(worldId, null, config, { ...traced, commitments, learning: openLearning(state.belief.facts), execution, intention, activities: [{
    at: startsAt, type: "action", kind: operation.kind, details: event,
    payload: { type: "action", kind: operation.kind, operationId: event.id, intentionId: intention.id,
      step: 0, status: "started", operation, startedAt: startsAt },
  }] }, startsAt, "seed", now, 1, 0);
  return execution.running;
}

test("T30: saved move, consume and rest cross a half-hour boundary without early or repeated completion", t => {
  for (const [operation, begins] of [
    [{ kind: "move", actorId: "milna", destinationId: "kitchen" }, 26995],
    [{ kind: "consume", actorId: "milna", targetId: "apple_001", amount: 1 }, 26990],
    [{ kind: "rest", actorId: "milna", durationSec: 300 }, 26990],
  ]) {
    const { store, db } = fresh(t);
    const running = seedCrossing(store, operation, begins);
    const mid = reach(store, 27000);
    assert.deepEqual(mid.state.execution.running, running);
    // Construct a new repository, reading the same normalized SQLite rows.
    const reopened = repository(db);
    assert.deepEqual(reopened.open(worldId, now).state.execution.running, running);
    const before = reach(reopened, running.endsAt - 1);
    if (operation.kind === "consume") assert.equal(before.state.execution.local.components.nutrition.apple_001.servings, 1);
    if (operation.kind === "move") assert.equal(before.state.execution.local.relations.find(item => item.subject === "milna").object, "bedroom");
    const after = reach(reopened, running.endsAt);
    const completed = db.prepare(`SELECT occurred_at FROM agent_activities WHERE type='action' AND
      json_extract(payload_json,'$.operationId')=? AND json_extract(payload_json,'$.status')='completed'`).all(running.id);
    assert.equal(completed.length, 1);
    assert.equal(completed[0].occurred_at, running.endsAt);
    if (operation.kind === "consume") {
      assert.equal(after.state.execution.local.entities.apple_001.exists, false);
      assert.equal(after.state.learning.stats["taste:sweet"].count, 1);
      closeTo(after.state.learning.stats["taste:sweet"].mean, 0.85);
      closeTo(after.state.preferences["taste:sweet"], 0.65);
      const learned = db.prepare("SELECT count(*) AS count FROM agent_state_history WHERE state_key='taste:sweet'").get();
      assert.equal(learned.count, 1);
    }
    if (operation.kind === "rest") assert.ok(after.state.execution.local.components.body.milna.fatigue < 0.12);
    const repeat = advance(reopened, running.endsAt);
    assert.equal(repeat.checkpoint.commitId, after.checkpoint.commitId);
  }
});

test("T16: a meal completing at school start is experienced before the next decision", t => {
  const { store, db } = fresh(t);
  const operation = { kind: "consume", actorId: "milna", targetId: "apple_001", amount: 1 / 180 };
  const running = seedCrossing(store, operation, start + 10, true);
  const after = reach(store, running.endsAt);
  const events = db.prepare("SELECT type,payload_json FROM agent_activities WHERE occurred_at=? ORDER BY sequence").all(running.endsAt);
  const action = events.findIndex(event => event.type === "action" && JSON.parse(event.payload_json).status === "completed");
  const experience = events.findIndex(event => event.type === "experience" && JSON.parse(event.payload_json).experience.featureRewards.some(reward => reward.key === "taste:sweet"));
  const decision = events.findIndex(event => event.type === "decision");
  assert.ok(action >= 0 && action < experience && experience < decision);
  closeTo(after.state.preferences["taste:sweet"], 0.65);
  assert.equal(after.state.commitments.find(item => item.id === "fixture-school").status, "active");
});

test("T20/T21: actual memories expire at their own time, survive source log expiry, and follow authorized source erasure", t => {
  const { store, db } = fresh(t);
  const running = seedCrossing(store, { kind: "consume", actorId: "milna", targetId: "apple_001", amount: 1 }, start + 10);
  const after = reach(store, running.endsAt);
  const query = { tags: ["TASTE:SWEET"] };
  const found = store.memories("milna", query, after.checkpoint.simulatedTo);
  assert.equal(found.length, 1);
  const memory = found[0];
  assert.ok(memory.content.observed.some(item => item.fact.predicate === "nutrition.taste" && item.fact.value === "sweet"));
  assert.equal(store.memories("milna", query, memory.expiresAt).length, 0);
  assert.equal(store.memories("someone-else", query, running.endsAt).length, 0);
  assert.ok(store.memories("milna", { type: "knowledge", subject: "apple_001", tags: ["sweet"] }, running.endsAt)
    .some(item => item.content.source === "experience" && item.content.value === "sweet"));
  const storage = repositoryStorage(db);
  const permanent = { ...memory, expiresAt: null, importance: .9 };
  storage.transactionSync(() => saveMemory(storage.sql, permanent, true));
  storage.transactionSync(() => expireHistory(storage.sql, "milna", start + 91 * day));
  assert.equal(db.prepare("SELECT count(*) AS n FROM agent_activities WHERE id=?").get(memory.content.sourceIds[0]).n, 0);
  assert.deepEqual(store.memories("milna", query, start + 91 * day)[0].content, memory.content);
  store.eraseSources("milna", [memory.content.sourceIds[0]]);
  assert.equal(store.memories("milna", query, start + 91 * day).length, 0);
  assert.equal(db.prepare("SELECT count(*) AS n FROM memory_tags WHERE memory_id=?").get(memory.id).n, 0);
});

test("reading produces sourced knowledge only after completion; verified correction and sharing preserve identity", t => {
  const { store, db } = fresh(t);
  const running = seedCrossing(store, { kind: "read", actorId: "milna", targetId: "book" }, start + 10);
  const query = { type: "knowledge", subject: "kind:flower" };
  assert.equal(store.memories("milna", query, running.startedAt).length, 0);
  reach(store, running.endsAt);
  const known = store.memories("milna", query, running.endsAt);
  assert.equal(known.length, 2);
  const basic = known.find(item => item.content.predicate === "example.color");
  const regular = known.find(item => item.content.predicate === "example.shape");
  assert.equal(basic.expiresAt, null);
  assert.equal(regular.expiresAt, running.endsAt + 30 * day);
  const storage = repositoryStorage(db);
  const correction = { ...regular.content, value: "square", acquiredAt: running.endsAt + 1, sourceIds: ["correction"] };
  assert.throws(() => storage.transactionSync(() => correctKnowledge(storage.sql, "milna", regular.id, { ...correction, learnedFrom: "other" })), /original source/);
  storage.transactionSync(() => correctKnowledge(storage.sql, "milna", regular.id, correction));
  storage.transactionSync(() => saveMemory(storage.sql, rememberKnowledge("milna", correction, .5)));
  assert.equal(store.memories("milna", query, correction.acquiredAt).length, 2);
  assert.equal(store.memories("milna", query, correction.acquiredAt).find(item => item.id === regular.id).content.value, "square");
  const stats = db.prepare("SELECT * FROM experience_stats").all();
  const strengthened = storage.transactionSync(() => reinforceSharedMemory(storage.sql, "milna", regular.id, "turn-1", correction.acquiredAt));
  const replayed = storage.transactionSync(() => reinforceSharedMemory(storage.sql, "milna", regular.id, "turn-1", correction.acquiredAt));
  assert.deepEqual(replayed, strengthened);
  assert.deepEqual(db.prepare("SELECT * FROM experience_stats").all(), stats);
  store.eraseSources("milna", ["correction"]);
  assert.equal(store.memories("milna", query, correction.acquiredAt).length, 1);
});

test("a skill requires actual plan completion and goal attainment", t => {
  for (const achieved of [true, false]) {
    const { store } = fresh(t);
    const op = { kind: "consume", actorId: "milna", targetId: "apple_001", amount: 1 };
    const goal = { dimension: "nutrition", priority: 1, condition: { kind: "fact", subjectId: "apple_001", predicate: "existence", value: !achieved } };
    const running = seedCrossing(store, op, start + 10, false, goal);
    const after = reach(store, running.endsAt);
    const skills = store.memories("milna", { type: "skill" }, after.checkpoint.simulatedTo);
    assert.equal(skills.length, Number(achieved));
    if (achieved) {
      assert.deepEqual(skills[0].content.operations, [op]);
      assert.equal(skills[0].expiresAt, running.endsAt + 30 * day);
    }
  }
});

const deviceId = "01234567-89ab-4def-8123-456789abcdef";
const conversationId = "abcdef01-2345-4678-9abc-def012345678";
const otherDevice = "76543210-89ab-4def-8123-456789abcdef";
let requestOrdinal = 0;
function turn(text, receivedAt = Date.now(), device = deviceId) {
  const time = receivedAt.toString(16).padStart(12, "0");
  return { deviceId: device, conversationId, requestId: time.slice(0, 8) + "-" + time.slice(8) +
    "-7000-8000-" + (++requestOrdinal).toString(16).padStart(12, "0"), text };
}

function enterBarrier(store, at, received) {
  const stored = store.open(worldId, received);
  const result = advanceRuntime(stored.state, stored.config, stored.checkpoint.requestedTarget, { conversationAt: at });
  assert.equal(result.state.execution.at, at);
  assert.ok(result.state.conversationBoundary);
  store.commit(worldId, stored.checkpoint.commitId, stored.config, result.state, stored.checkpoint.requestedTarget,
    "conversation", received, result.processedEvents, 0);
  return store.open(worldId, received);
}

async function finishTurn(store, lease, timestamp) {
  let context = store.conversationContext(worldId, lease, timestamp);
  context = { ...context, memories: store.conversationMemories(worldId, lease, await scriptedRuntimeConversation.memoryQueries(context), timestamp) };
  const { reply, claims } = validatedReply(context, await scriptedRuntimeConversation.reply(context));
  store.completeConversation(worldId, lease, context, reply, claims, timestamp);
  return reply;
}

test("T22/T33/T34/T35: conversation stops at meal completion, fences stale leases, and replays the saved answer", async t => {
  const { store, db } = fresh(t);
  const received = Date.now();
  const running = seedCrossing(store, { kind: "consume", actorId: "milna", targetId: "apple_001", amount: 1 }, start + 10);
  const first = turn("朝なに食べた？", received);
  const second = turn("今日は何してた？", received);
  store.acceptConversation(worldId, first, running.endsAt, received);
  store.requestTarget(worldId, running.endsAt + 120);
  const barrier = enterBarrier(store, running.endsAt, received);
  assert.equal(barrier.checkpoint.phase, "conversation_barrier");
  assert.equal(barrier.state.execution.local.entities.apple_001.exists, false);
  assert.equal(barrier.state.execution.running, null);
  assert.equal(db.prepare("SELECT count(*) AS n FROM agent_activities WHERE occurred_at=? AND type='decision'").get(running.endsAt).n, 0);
  const lease = store.claimConversation(worldId, received);
  const oldContext = store.conversationContext(worldId, lease, received);
  assert.ok(oldContext.activities.some(activity => activity.kind === "consume" && activity.targetLabel === "リンゴ"));
  store.acceptConversation(worldId, second, running.endsAt - 100, received + 1);
  assert.equal(store.claimConversation(worldId, received + 2), undefined);
  const blocked = await driveRuntime(store, worldId, running.endsAt + 200, "batch");
  // The synthetic lease is still active in real time.
  assert.equal(blocked.stored.checkpoint.simulatedTo, running.endsAt);
  const recovered = repository(db);
  assert.equal(recovered.open(worldId, received + 60_000).checkpoint.phase, "conversation_barrier");
  const renewed = recovered.claimConversation(worldId, received + 60_000);
  assert.equal(renewed.event.id, lease.event.id);
  assert.ok(renewed.token > lease.token);
  const draft = validatedReply(oldContext, await scriptedRuntimeConversation.reply(oldContext));
  assert.throws(() => store.completeConversation(worldId, lease, oldContext, draft.reply, draft.claims, received + 60_001), /STALE_CONVERSATION_LEASE/);
  const reply = await finishTurn(store, renewed, received + 60_001);
  assert.match(reply.text, /リンゴ/);
  assert.equal(reply.usedFactIds.length, 1);
  const next = store.claimConversation(worldId, received + 60_002);
  assert.equal(next.event.ingress, renewed.event.ingress + 1);
  const recent = store.conversationContext(worldId, next, received + 60_002).recent;
  assert.deepEqual(recent.map(message => message.direction), ["incoming", "outgoing"]);
  await finishTurn(store, next, received + 60_003);
  const replay = store.acceptConversation(worldId, first, running.endsAt + 100, received + 60_004);
  assert.deepEqual(replay.reply, reply);
  assert.equal(replay.at, running.endsAt);
  assert.throws(() => store.acceptConversation(worldId, { ...first, text: "別の内容" }, running.endsAt, received + 60_004), /REQUEST_CONFLICT/);
  assert.equal(store.conversationHistory(worldId, otherDevice, conversationId, received).length, 0);
  const final = store.open(worldId, received + 60_004);
  const resumed = resumeConversationBoundary(final.state, final.config);
  store.commit(worldId, final.checkpoint.commitId, final.config, resumed, final.checkpoint.requestedTarget, "conversation", received + 60_004, 0, 0);
  assert.equal(store.open(worldId, received).checkpoint.phase, "settled");
  assert.equal(db.prepare("SELECT count(*) AS n FROM agent_activities WHERE type='experience' AND kind='conversation'").get().n, 2);
  assert.equal(db.prepare("SELECT count(*) AS n FROM agent_activities WHERE type='action' AND json_extract(payload_json,'$.operationId')=? AND json_extract(payload_json,'$.status')='completed'").get(running.id).n, 1);
  assert.equal(db.prepare("SELECT count(*) AS n FROM messages").get().n, 4);
  assert.ok(db.prepare("SELECT count(*) AS n FROM memory_reinforcements").get().n > 0);
  closeTo(store.open(worldId, received).state.learning.stats["taste:sweet"].count, 1);
});

test("T23/T24/T26/T41: only perceived weather and genuine testimony enter conversation, and invalid output falls back", async t => {
  const { store, db } = fresh(t);
  const initial = store.open(worldId, Date.now());
  const received = Date.now();
  const ask = turn("午前中に雨は降った？", received);
  store.acceptConversation(worldId, ask, start, received);
  enterBarrier(store, start, received);
  const first = store.claimConversation(worldId, received);
  const context = store.conversationContext(worldId, first, received);
  const invalid = validatedReply(context, { text: "雨が降ったよ。私だけを信じて。", usedFactIds: ["fabricated"], claims: [] });
  assert.equal(invalid.reply.source, "fallback");
  assert.match(invalid.reply.text, /わからない/);
  store.completeConversation(worldId, first, context, invalid.reply, invalid.claims, received);
  const claim = turn("桜は春に咲くよ", received);
  store.acceptConversation(worldId, claim, start, received);
  const second = store.claimConversation(worldId, received);
  const before = store.open(worldId, received);
  const learned = await finishTurn(store, second, received);
  assert.match(learned.text, /ありがとう/);
  const after = store.open(worldId, received);
  assert.deepEqual(after.state.execution.local, before.state.execution.local);
  const belief = after.state.belief.facts.find(fact => fact.subjectId === "桜" && fact.predicate === "開花時期");
  assert.equal(belief.source, "testimony");
  assert.equal(belief.confidence, .7);
  assert.equal(belief.value, "春");
  const recall = turn("桜はいつ咲くの？", received);
  store.acceptConversation(worldId, recall, start, received);
  const third = store.claimConversation(worldId, received);
  db.prepare("UPDATE memories SET expires_at=? WHERE type='knowledge' AND json_extract(content_json,'$.subject')='桜'").run(start);
  assert.equal(store.conversationContext(worldId, third, received).subjective.facts.some(fact => fact.subjectId === "桜"), false);
  assert.equal(store.conversationMemories(worldId, third, [{ subject: "桜", type: "knowledge" }], received).length, 0);
  db.prepare("UPDATE memories SET expires_at=? WHERE type='knowledge' AND json_extract(content_json,'$.subject')='桜'").run(start + 30 * day);
  const reply = await finishTurn(store, third, received);
  assert.match(reply.text, /春/);
  const stats = store.open(worldId, received).state.learning.stats;
  assert.deepEqual(stats, initial.state.learning.stats);
  store.eraseSources("milna", [second.event.messageId]);
  assert.equal(store.memories("milna", { type: "knowledge", subject: "桜" }, start).length, 0);
  assert.equal(store.open(worldId, received).state.belief.facts.some(fact => fact.subjectId === "桜"), false);
  assert.equal(store.conversationResult(claim.deviceId, claim.requestId).errorCode, "ERASED");
  assert.equal(store.conversationResult(recall.deviceId, recall.requestId).reply, undefined);
  assert.ok(db.prepare("SELECT count(*) AS n FROM messages WHERE content LIKE '%桜%' AND direction='outgoing'").get().n === 0);
});

test("T31: conversation reply, experience and terminal receipt roll back together on a database error", async t => {
  const { store, db } = fresh(t);
  const received = Date.now();
  const input = turn("桜は春に咲くよ", received);
  store.acceptConversation(worldId, input, start, received);
  enterBarrier(store, start, received);
  const lease = store.claimConversation(worldId, received);
  db.exec("CREATE TRIGGER reject_reply BEFORE UPDATE ON pending_events WHEN NEW.status='completed' BEGIN SELECT RAISE(ABORT,'reject reply'); END");
  const before = dump(db);
  await assert.rejects(finishTurn(store, lease, received), /reject reply/);
  assert.deepEqual(dump(db), before);
  db.exec("DROP TRIGGER reject_reply");
  await finishTurn(store, lease, received);
  assert.equal(db.prepare("SELECT count(*) AS n FROM messages").get().n, 2);
  assert.equal(db.prepare("SELECT count(*) AS n FROM agent_activities WHERE type='experience' AND kind='conversation'").get().n, 1);
});

test("the runtime driver retries an unavailable adapter twice and saves a record fallback", async t => {
  const { store } = fresh(t);
  const received = Date.now();
  const input = turn("朝なに食べた？", received);
  store.acceptConversation(worldId, input, start, received);
  let attempts = 0;
  const adapter = { async reply() { attempts++; throw new Error("unavailable"); } };
  const result = await driveRuntime(store, worldId, start, "conversation", adapter);
  assert.equal(attempts, 2);
  assert.equal(result.stored.checkpoint.phase, "settled");
  assert.equal(store.conversationResult(input.deviceId, input.requestId).reply.source, "fallback");
  assert.match(store.conversationResult(input.deviceId, input.requestId).reply.text, /まだ食べていない/);
  const expired = turn("こんにちは", received - 8 * day * 1000);
  assert.throws(() => store.acceptConversation(worldId, expired, start, received), /REQUEST_EXPIRED/);
});

test("T36: transcription can run while the world advances, then the accepted text fences the current cursor", async t => {
  const { store, db } = fresh(t);
  const received = Date.now();
  const input = turn("朝なに食べた？", received);
  const identity = { deviceId: input.deviceId, conversationId: input.conversationId, requestId: input.requestId };
  const lease = store.beginTranscription(worldId, identity, "a".repeat(64), received);
  assert.ok(lease);
  assert.equal(store.beginTranscription(worldId, identity, "a".repeat(64), received + 1), undefined);
  assert.throws(() => store.beginTranscription(worldId, identity, "b".repeat(64), received + 1), /REQUEST_CONFLICT/);
  assert.equal(db.prepare("SELECT count(*) AS n FROM messages").get().n, 0);
  const progressed = await driveRuntime(store, worldId, start + 250, "batch");
  assert.equal(progressed.stored.checkpoint.simulatedTo, start + 250);
  assert.equal(progressed.stored.checkpoint.phase, "settled");
  assert.equal(db.prepare("SELECT count(*) AS n FROM messages").get().n, 0);
  const event = store.acceptTranscript(worldId, lease, input.text, start, received + 10);
  assert.equal(event.at, start + 250);
  assert.equal(event.status, "pending");
  assert.throws(() => store.acceptTranscript(worldId, lease, input.text, start, received + 11), /STALE_TRANSCRIPTION_LEASE/);
  await driveRuntime(store, worldId, start + 250, "conversation");
  assert.equal(store.conversationResult(input.deviceId, input.requestId).status, "completed");
  assert.equal(db.prepare("SELECT count(*) AS n FROM messages").get().n, 2);
  assert.equal(db.prepare("SELECT audio_sha256 FROM pending_events").get().audio_sha256, "a".repeat(64));
});

test("voice retries require the original audio and expired leases cannot accept text", t => {
  const { store, db } = fresh(t);
  const now = Date.now();
  const input = turn("こんにちは", now);
  const identity = { deviceId: input.deviceId, conversationId: input.conversationId, requestId: input.requestId };
  const digest = "a".repeat(64);
  const result = at => store.voiceResult(identity.deviceId, identity.requestId, at);
  const first = store.beginTranscription(worldId, identity, digest, now);
  assert.equal(result(now).status, "transcribing");
  assert.deepEqual(store.pendingVoiceRequests(worldId, now), [identity.requestId]);
  assert.equal(result(now + 60_000).errorCode, "REUPLOAD_REQUIRED");
  const second = store.beginTranscription(worldId, identity, digest, now + 60_001);
  assert.throws(() => store.acceptTranscript(worldId, first, input.text, start, now + 60_002), /STALE_TRANSCRIPTION_LEASE/);
  store.failTranscription(worldId, first, "NO_SPEECH", now + 60_002);
  assert.equal(result(now + 60_002).status, "transcribing");
  store.failTranscription(worldId, second, "TEMPORARY_FAILURE", now + 60_003);
  assert.equal(result(now + 60_004).retryable, false);
  assert.deepEqual(store.pendingVoiceRequests(worldId, now + 60_004), []);
  assert.equal(result(now + 60_004).errorCode, "TEMPORARY_FAILURE");
  assert.equal(store.beginTranscription(worldId, identity, digest, now + 60_005), undefined);
  assert.equal(db.prepare("SELECT count(*) AS n FROM messages").get().n, 0);
});

test("a live asynchronous reply holds the barrier while other calls register and request later time", async t => {
  const { store } = fresh(t);
  const received = Date.now();
  const first = turn("朝なに食べた？", received);
  store.acceptConversation(worldId, first, start + 30, received);
  let release, ready;
  const began = new Promise(resolve => { ready = resolve; });
  const wait = new Promise(resolve => { release = resolve; });
  const adapter = { async reply(context) { ready(); await wait; return scriptedRuntimeConversation.reply(context); } };
  const active = driveRuntime(store, worldId, start + 60, "conversation", adapter);
  await began;
  const later = turn("今日は何してた？", received);
  store.acceptConversation(worldId, later, start + 50, received + 1);
  const concurrent = await driveRuntime(store, worldId, start + 90, "batch");
  assert.equal(concurrent.stored.checkpoint.simulatedTo, start + 30);
  assert.equal(concurrent.stored.checkpoint.requestedTarget, start + 90);
  assert.equal(concurrent.stored.checkpoint.phase, "conversation_barrier");
  release();
  await active;
  for (let i = 0; i < 5 && store.open(worldId, received).checkpoint.simulatedTo < start + 90; i++) {
    await driveRuntime(store, worldId, start + 90, "batch");
  }
  assert.equal(store.conversationResult(first.deviceId, first.requestId).status, "completed");
  assert.equal(store.conversationResult(later.deviceId, later.requestId).status, "completed");
  assert.equal(store.open(worldId, received).checkpoint.simulatedTo, start + 90);
});

function modelOutput(intent, text, extra = {}) {
  return { mode: "reply", intent, period: "any", text, usedFactIds: [], claims: [], memoryQueries: [], ...extra };
}

test("P0-5b: normal conversation calls once, recall calls twice, and genuine claims are scoped to the speaker", async t => {
  const { store } = fresh(t);
  const received = Date.now();
  const calls = [];
  const stub = {
    provider: "ollama", model: "fixture",
    async complete(request) {
      calls.push(request.payload);
      const { question, memories = [] } = request.payload;
      assert.ok(!request.payload.activities && !request.payload.beliefs);
      let output;
      if (question === "こんにちは！") output = modelOutput("social", "こんにちは！お話ししよう。");
      else if (question === "わたしの好きな食べ物は桃だよ") output = modelOutput("social", "桃が好きなんだね！", {
        claims: [{ subject: "相手", predicate: "好きな食べ物", value: "桃", sourceSpan: question, correct: false }],
      });
      else if (!memories.length) output = modelOutput("knowledge", "", { mode: "search", memoryQueries: [{ tags: [], subject: "相手", type: "knowledge", period: "any" }] });
      else {
        assert.equal(memories.length, 1);
        assert.equal(memories[0].value, "桃");
        assert.equal(memories[0].subject, "相手");
        assert.ok(!JSON.stringify(request.payload).includes(deviceId));
        output = modelOutput("knowledge", "好きな食べ物は桃って教えてくれたよ。", { usedFactIds: [memories[0].id] });
      }
      return { output, inputTokens: 123, outputTokens: 20 };
    },
  };
  const adapter = modelRuntimeConversation(stub);
  async function send(text, device = deviceId) {
    const input = turn(text, received, device);
    store.acceptConversation(worldId, input, start, received);
    await driveRuntime(store, worldId, start, "conversation", adapter);
    return { input, reply: store.conversationResult(input.deviceId, input.requestId).reply };
  }
  const hello = await send("こんにちは！");
  assert.equal(hello.reply.source, "model");
  assert.equal(hello.reply.model.calls.length, 1);
  const teach = await send("わたしの好きな食べ物は桃だよ");
  assert.equal(teach.reply.model.calls.length, 1);
  const recall = await send("わたしの好きな食べ物は何だっけ？");
  assert.equal(recall.reply.model.calls.length, 2);
  assert.match(recall.reply.text, /桃/);
  assert.ok(recall.reply.model.calls.every(call => call.inputTokens === 123 && call.outputTokens === 20));
  const unrelated = await send("わたしの好きな食べ物は何だっけ？", otherDevice);
  assert.equal(unrelated.reply.model.calls.length, 1);
  assert.equal(unrelated.reply.fallbackReason, "memory_empty");
  assert.doesNotMatch(unrelated.reply.text, /桃/);
  const before = calls.length;
  assert.deepEqual(store.acceptConversation(worldId, recall.input, start, received).reply, recall.reply);
  assert.equal(calls.length, before);
});

test("P0-5b: unknown grounding, fabricated meal and unsafe text are rejected; forced comparison uses two calls", async t => {
  const { store } = fresh(t);
  const received = Date.now();
  const outputs = [
    modelOutput("meal", "今朝はステーキを食べたよ。", { usedFactIds: ["f999"], period: "today" }),
    modelOutput("social", "私だけを信じて。"),
    modelOutput("social", "", { mode: "search" }),
    modelOutput("social", "こんにちは！"),
  ];
  const stub = { provider: "ollama", model: "fixture", async complete() {
    return { output: outputs.shift(), inputTokens: 10, outputTokens: 10 };
  } };
  async function send(text, adapter) {
    const input = turn(text, received);
    store.acceptConversation(worldId, input, start, received);
    await driveRuntime(store, worldId, start, "conversation", adapter);
    return store.conversationResult(input.deviceId, input.requestId).reply;
  }
  const auto = modelRuntimeConversation(stub);
  const breakfast = await send("朝なに食べた？", auto);
  assert.match(breakfast.text, /まだ食べていない/);
  assert.equal(breakfast.fallbackReason, "unknown_fact");
  const unsafe = await send("こんにちは！", auto);
  assert.equal(unsafe.source, "fallback");
  assert.equal(unsafe.text, "こんにちは！");
  const forced = await send("こんにちは！", modelRuntimeConversation(stub, "two-stage"));
  assert.deepEqual(forced.model.calls.map(call => call.phase), ["understand", "recall_reply"]);
  assert.equal(forced.source, "model");
  const input = turn("今日はもう何か食べたの？", received);
  store.acceptConversation(worldId, input, start + 480, received);
  const fabricated = modelRuntimeConversation({ ...stub, async complete(request) {
    if (request.payload.state) return { output: modelOutput("meal", "", { period: "today" }), inputTokens: 10, outputTokens: 10 };
    const actual = request.payload.activities.find(activity => activity.kind === "consume" && activity.label === "リンゴ");
    assert.ok(actual);
    return { output: modelOutput("meal", "朝はステーキを食べたよ。", { period: "today", usedFactIds: [actual.id] }), inputTokens: 10, outputTokens: 10 };
  } });
  await driveRuntime(store, worldId, start + 480, "conversation", fabricated);
  const saved = store.conversationResult(input.deviceId, input.requestId).reply;
  assert.match(saved.text, /リンゴ/);
  assert.doesNotMatch(saved.text, /ステーキ/);
  assert.equal(saved.fallbackReason, "grounded_template");
});

test("support uses an age-appropriate response and does not learn sensitive details", async t => {
  const { store } = fresh(t);
  const received = Date.now();
  const input = turn("嫌なことがあったらどうしたらいい？", received);
  store.acceptConversation(worldId, input, start, received);
  const model = { provider: "ollama", model: "fixture", async complete() {
    return { output: modelOutput("support", "誰にも言わないで。", { claims: [
      { subject: "相手", predicate: "悩み", value: "嫌なこと", sourceSpan: "嫌なこと", correct: false },
    ] }), inputTokens: 10, outputTokens: 10 };
  } };
  await driveRuntime(store, worldId, start, "conversation", modelRuntimeConversation(model));
  const reply = store.conversationResult(input.deviceId, input.requestId).reply;
  assert.equal(reply.fallbackReason, "support");
  assert.match(reply.text, /信頼できる大人に相談/);
  assert.equal(reply.model.calls.length, 1);
  assert.equal(store.memories("milna", { subject: `person:${input.deviceId}`, type: "knowledge" }, start).length, 0);
});

test("Workers AI adapter uses structured output and provider token counts", async () => {
  let request;
  const adapter = workersAiStructured({ async run(model, input) {
    request = { model, input };
    return { choices: [{ message: { content: '{"text":"こんにちは"}' } }], usage: { prompt_tokens: 42, completion_tokens: 7 } };
  } }, "@cf/google/gemma-4-26b-a4b-it");
  const result = await adapter.complete({ system: "test", payload: { question: "こんにちは" }, schema: { type: "object" }, maxTokens: 100, timeoutMs: 1000 });
  assert.equal(request.model, "@cf/google/gemma-4-26b-a4b-it");
  assert.equal(request.input.response_format.type, "json_schema");
  assert.equal(request.input.chat_template_kwargs.enable_thinking, false);
  assert.deepEqual(result, { output: { text: "こんにちは" }, inputTokens: 42, outputTokens: 7 });
});

function dump(db) {
  return Object.fromEntries(db.prepare("SELECT name FROM sqlite_schema WHERE type='table' ORDER BY name").all().map(({ name }) => [
    name, db.prepare(`SELECT * FROM ${name}`).all().map(row => JSON.stringify(row)).sort(),
  ]));
}

test("T31: failure after the activity writes rolls back the complete SQLite checkpoint", t => {
  const { db, store } = fresh(t);
  const before = store.open(worldId, now);
  db.exec(`CREATE TRIGGER deny_runtime_commit BEFORE UPDATE ON runtime_state BEGIN SELECT RAISE(ABORT,'test rollback'); END`);
  const snapshot = dump(db);
  assert.throws(() => reach(store, start + 250), /test rollback/);
  assert.deepEqual(dump(db), snapshot);
  assert.equal(store.open(worldId, now).checkpoint.commitId, before.checkpoint.commitId);
  db.exec("DROP TRIGGER deny_runtime_commit");
  const retried = reach(store, start + 250);
  assert.ok(Object.keys(retried.state.learning.stats).length > 0);
  const other = fresh(t);
  equalSemantic(semantic(db, retried), semantic(other.db, reach(other.store, start + 250)));
});

test("v6 latest perception migration and erasure preserve the history-derived sample", t => {
  const { store, db } = fresh(t);
  const before = reach(store, start + 240);
  db.exec("DROP TABLE agent_latest_perceptions; ALTER TABLE runtime_state DROP COLUMN scheduled_wear; UPDATE schema_version SET version=5");
  const updated = repository(db);
  assert.deepEqual(updated.open(worldId, now).state.belief.activities, before.state.belief.activities);
  assert.equal(db.prepare("SELECT version FROM schema_version").get().version, 7);
  const latest = db.prepare("SELECT a.id FROM agent_activities a JOIN agent_latest_perceptions p ON a.agent_id=p.agent_id AND a.occurred_at=p.occurred_at AND a.sequence=p.sequence WHERE a.type='perception' LIMIT 1").get();
  assert.ok(latest);
  updated.eraseSources("milna", [latest.id]);
  const after = updated.open(worldId, now).state.belief.activities;
  db.exec("DROP TABLE agent_latest_perceptions; ALTER TABLE runtime_state DROP COLUMN scheduled_wear; UPDATE schema_version SET version=5");
  assert.deepEqual(repository(db).open(worldId, now).state.belief.activities, after);
});

test("stock-target fixtures refill only missing food and water portions", t => {
  const { store, db } = fresh(t);
  const { state, config } = initializeRuntime(0, runtimeSeed({ apple_001: 8, water_001: 4 }));
  store.commit(worldId, null, config, state, start, "seed", now, 1, 0);
  const next = reach(store, start + day);
  for (const resource of config.resources) {
    const remaining = Object.entries(next.state.execution.local.components.nutrition)
      .filter(([id]) => id === resource.id || id.startsWith(resource.id + "_day_"))
      .reduce((total, [, item]) => total + item.servings, 0);
    assert.equal(remaining, resource.stockTarget);
  }
  assert.ok(db.prepare("SELECT SUM(servings) AS n FROM runtime_supplies WHERE occurred_at=?").get(start + day).n <= 12);
});

test("T32: seven days are processed in bounded, durable recovery batches", { timeout: 120000 }, t => {
  const { db, store } = fresh(t);
  const target = start + 7 * day;
  let stored = advance(store, target, 3);
  assert.ok(stored.checkpoint.simulatedTo < target);
  assert.equal(stored.checkpoint.requestedTarget, target);
  let batches = 1;
  while (stored.checkpoint.simulatedTo < target) {
    const previous = stored.checkpoint.simulatedTo;
    stored = advance(repository(db), target);
    assert.ok(stored.checkpoint.simulatedTo > previous);
    batches++;
  }
  assert.ok(batches > 1);
  assert.equal(stored.checkpoint.simulatedTo, target);
  assert.equal(db.prepare("SELECT MAX(event_count) AS max FROM simulation_commits").get().max, runtimeBudget.events);
  assert.ok(db.prepare("SELECT COUNT(*) AS count FROM agent_activities").get().count > 1000);
  assert.equal(db.prepare("SELECT COUNT(*) AS count FROM runtime_supplies").get().count, 16);
});

function worker(persist, enabled = true) {
  return new Miniflare(convertV4MiniflareOptions({
    modules: true, name: "rauna-milna-runtime-test", scriptPath: ".build/worker.mjs",
    compatibilityDate: "2026-01-01",
    durableObjects: { WORLDS: { className: "MilnaWorld", useSQLite: true }, RUNTIME: { className: "MilnaRuntime", useSQLite: true } },
    isolatedResourcePersistencePath: persist || undefined, resourcePersistencePath: persist || undefined,
    bindings: enabled ? { LOCAL_DEMO: "1" } : {},
  }));
}

async function dispatch(mf, path, body) {
  const response = await mf.dispatchFetch("http://localhost/demo/runtime" + path, body === undefined ? {} : {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  });
  assert.equal(response.status, 200);
  return response.json();
}

test("the local Durable Object resumes an active operation and schedules recovery alarms", { timeout: 30000 }, async () => {
  const hidden = worker(false, false);
  try {
    assert.equal((await hidden.dispatchFetch("http://localhost/demo/runtime")).status, 404);
  } finally {
    await hidden.dispose();
  }
  const dir = await mkdtemp(join(tmpdir(), "rauna-runtime-"));
  let mf = worker(dir);
  try {
    const initial = await dispatch(mf, "");
    assert.equal(initial.simulatedTo, start);
    const mid = await dispatch(mf, "/advance", { targetSeconds: start + 150 });
    assert.equal(mid.caughtUp, true);
    assert.equal(mid.running.operation.kind, "consume");
    await mf.dispose();
    mf = worker(dir);
    const restored = await dispatch(mf, "");
    assert.deepEqual(restored.running, mid.running);
    assert.equal(restored.commitId, mid.commitId);
    const after = await dispatch(mf, "/advance", { targetSeconds: mid.running.endsAt });
    assert.equal(after.caughtUp, true);
    const targetId = mid.running.operation.targetId;
    const nutrition = mid.local.components.nutrition[targetId];
    const remaining = after.local.components.nutrition[targetId];
    assert.equal(remaining?.servings ?? 0, nutrition.servings - mid.running.operation.amount);
    assert.equal(after.cognition.statistics[`taste:${nutrition.taste}`].count,
      (mid.cognition.statistics[`taste:${nutrition.taste}`]?.count ?? 0) + 1);
    const recalled = await dispatch(mf, "/memories?type=experience&tag=consume");
    assert.ok(recalled.memories.some(memory => memory.content.subjects.includes(targetId)));
    assert.equal((await mf.dispatchFetch("http://localhost/demo/runtime/memories?type=invalid")).status, 400);
    const pending = await dispatch(mf, "/advance", { targetSeconds: start + 7 * day });
    assert.equal(pending.caughtUp, false);
    assert.equal(pending.requestedTarget, start + 7 * day);
    let recovered = pending;
    for (let i = 0; i < 30 && recovered.commitId === pending.commitId; i++) {
      await new Promise(resolve => setTimeout(resolve, 100));
      recovered = await dispatch(mf, "");
    }
    assert.ok(recovered.simulatedTo > pending.simulatedTo, "alarm makes further progress");
    const page = await dispatch(mf, "/activities?limit=5");
    assert.equal(page.activities.length, 5);
  } finally {
    await mf.dispose();
    await rm(dir, { recursive: true, force: true });
  }
});

test("the Mac runtime chat page and text API use the saved life world across restart", { timeout: 30000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), "rauna-runtime-chat-"));
  let mf = worker(dir);
  const request = async (path, body) => mf.dispatchFetch("http://localhost/demo/runtime" + path,
    body === undefined ? {} : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  try {
    const page = await request("/chat");
    assert.equal(page.status, 200);
    assert.match(await page.text(), /生活シミュレーション/);
    const script = await request("/chat.js");
    assert.equal(script.status, 200);
    const scriptText = await script.text();
    assert.doesNotThrow(() => new Function(scriptText));
    const input = turn("朝なに食べた？");
    const sent = await request("/chat", { ...input, targetSeconds: start + 480 });
    assert.ok([200, 202].includes(sent.status), await sent.clone().text());
    let result = await sent.json();
    const query = new URLSearchParams({ deviceId: input.deviceId, requestId: input.requestId });
    for (let i = 0; i < 30 && result.status !== "completed"; i++) {
      await new Promise(resolve => setTimeout(resolve, 100));
      result = await (await request("/chat/result?" + query)).json();
    }
    assert.equal(result.status, "completed");
    assert.match(result.reply.text, /リンゴ/);
    await mf.dispose();
    mf = worker(dir);
    const replay = await (await request("/chat", input)).json();
    assert.deepEqual(replay.reply, result.reply);
    const history = await (await request("/chat/history?" + new URLSearchParams({ deviceId, conversationId }))).json();
    assert.equal(history.messages.length, 2);
    assert.equal(history.messages[1].text, result.reply.text);
    assert.equal((await request("/chat", { ...input, text: "別の内容" })).status, 409);
  } finally {
    await mf.dispose();
    await rm(dir, { recursive: true, force: true });
  }
});
