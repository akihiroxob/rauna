import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { deviceRuntimeSeed } from "../.build/test/application/runtime-config.mjs";
import { initializeRuntime } from "../.build/test/application/simulation-runtime.mjs";
import { modelRuntimeConversation } from "../.build/test/application/runtime-model.mjs";
import { expireHistory, searchMemory } from "../.build/test/infrastructure/runtime-memory-storage.mjs";
import { driveRuntime } from "../.build/test/infrastructure/runtime-driver.mjs";
import { repository, repositoryStorage } from "../scripts/local-runtime-store.mjs";

const worldId = "milna-runtime-demo";
const day = 86400;
const start = 350 * day;
const adopted = [...readFileSync(new URL("../../../docs/milna-memories.md", import.meta.url), "utf8")
  .matchAll(/^\| \d+ \| (?:設定|新規) \| ([^|]+) \| ([^|]+) \|$/gm)].map(([, period, text]) => [period, text]);

function world(t) {
  const db = new DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys=ON");
  t.after(() => db.close());
  const store = repository(db);
  const { config, state } = initializeRuntime(start, deviceRuntimeSeed());
  store.commit(worldId, null, config, state, start, "seed", Date.now(), 1, 0);
  return { sql: repositoryStorage(db).sql, store };
}

function conversation(store) {
  const deviceId = randomUUID(), conversationId = randomUUID();
  return async (text, complete) => {
    const now = Date.now();
    const stamp = now.toString(16).padStart(12, "0");
    const requestId = `${stamp.slice(0, 8)}-${stamp.slice(8)}-7${randomUUID().slice(15)}`;
    store.acceptConversation(worldId, { deviceId, conversationId, requestId, text }, start, now);
    const model = { provider: "ollama", model: "fixture", async complete({ payload }) {
      return { output: { mode: "reply", period: "childhood", text: "架空の返答", usedFactIds: [], claims: [], memoryQueries: [], ...complete(payload) },
        inputTokens: 1, outputTokens: 1 };
    } };
    await driveRuntime(store, worldId, start, "conversation", modelRuntimeConversation(model));
    return store.conversationResult(deviceId, requestId).reply;
  };
}

test("a device world starts with exactly the adopted memories, and they never fade", t => {
  const { sql } = world(t);
  const early = at => searchMemory(sql, "milna", { undated: true }, at);
  const sorted = rows => rows.map(row => JSON.stringify(row)).sort();
  assert.equal(adopted.length, 44);
  assert.deepEqual(sorted(early(start).map(({ content }) => [content.period, content.summary])), sorted(adopted));
  assert.deepEqual(early(start).flatMap(({ content }) => content.learnedFrom ?? []).sort(), ["お母さん", "お父さん"]);
  const later = start + 400 * day;
  expireHistory(sql, "milna", later);
  assert.equal(early(later).length, 44);
});

test("early memories are never mistaken for something that happened yesterday", t => {
  const { sql } = world(t);
  const at = start + day;
  const found = query => searchMemory(sql, "milna", query, at).filter(memory => memory.occurredAt === null).length;
  assert.equal(found({ type: "experience", from: start, to: at }), 0);
  assert.equal(found({ type: "experience", from: 0 }), 0);
  assert.ok(found({ tags: ["フィア"] }) > 0);
});

test("Milna tells one adopted memory word for word and prefers one she has not told", async t => {
  const { sql, store } = world(t);
  const ask = conversation(store);
  const told = [];
  for (let turn = 0; turn < 3; turn++) {
    const reply = await ask("思い出を聞かせて", payload => {
      if (payload.known) return { intent: "memory", mode: "search" };
      assert.equal(payload.memories.length, 44);
      assert.equal(payload.memories.filter(memory => memory.told).length, turn);
      assert.ok(!payload.memories[0].told);
      // Even if the model repeats itself, an open question gets another story.
      return { another: true, memory: payload.memories.at(-1).id };
    });
    assert.ok(adopted.some(([, text]) => text === reply.text), reply.text);
    assert.equal(reply.model.calls.length, 2);
    told.push(reply.text);
  }
  assert.equal(new Set(told).size, 3);
  // Erasing a conversation must not erase the memory Milna told in it.
  const spoken = searchMemory(sql, "milna", { undated: true }, start).filter(memory => told.includes(memory.content.summary));
  assert.ok(spoken.every(memory => memory.content.sourceIds.length === 1));
});

test("a past that is not in her memory is not invented", async t => {
  const { store } = world(t);
  const reply = await conversation(store)("宇宙に行ったときのこと覚えてる？", payload => payload.known
    ? { intent: "memory", text: "ロケットに乗ったよ。" } : { memory: "none" });
  assert.equal(reply.text, "え、忘れちゃった！");
});

test("an unanswerable question about the past still reaches the early memories", async t => {
  const { store } = world(t);
  const reply = await conversation(store)("けんかしたことある？", payload => payload.known
    ? { intent: "unknown", period: "any" } : { memory: payload.memories.find(memory => memory.text.startsWith("レノとけんか")).id });
  assert.match(reply.text, /^レノとけんかした/);
});

test("family questions are answered from what Milna knows in one call", async t => {
  const { store } = world(t);
  const reply = await conversation(store)("お父さんは何をしてる人？", payload => ({
    intent: "self", period: "any", usedFactIds: [payload.known.find(fact => fact.text.startsWith("お父さん")).id],
  }));
  assert.equal(reply.text, "お父さんのアルノは、エラの機器の技術者だよ。");
  assert.equal(reply.model.calls.length, 1);
});

test("a configured reset erases an older world once and keeps the new one", async t => {
  const persist = mkdtempSync(join(tmpdir(), "rauna-reset-"));
  t.after(() => rmSync(persist, { recursive: true, force: true }));
  const options = reset => convertV4MiniflareOptions({
    modules: true, name: "rauna-reset", durableObjectsPersist: persist, compatibilityDate: "2026-01-01",
    script: readFileSync(new URL("../.build/worker.mjs", import.meta.url), "utf8"),
    durableObjects: { WORLDS: { className: "MilnaWorld", useSQLite: true }, RUNTIME: { className: "MilnaRuntime", useSQLite: true } },
    bindings: { LOCAL_DEMO: "1", ...(reset ? { MILNA_RESET_BEFORE: reset } : {}) },
  });
  const mf = new Miniflare(options());
  t.after(() => mf.dispose());
  const runtime = async () => (await mf.getDurableObjectNamespace("RUNTIME")).getByName("device:test");
  const deviceId = randomUUID(), conversationId = randomUUID();
  const talk = async () => {
    const stamp = Date.now().toString(16).padStart(12, "0");
    const requestId = `${stamp.slice(0, 8)}-${stamp.slice(8)}-7${randomUUID().slice(15)}`;
    await (await runtime()).deviceChat({ deviceId, conversationId, requestId, text: "こんにちは！" });
  };
  const messages = async () => (await (await runtime()).chatHistory(deviceId, conversationId)).length;
  await talk();
  const said = await messages();
  assert.ok(said > 0);
  await mf.setOptions(options());
  assert.equal(await messages(), said);

  await new Promise(resolve => setTimeout(resolve, 5));
  const reset = new Date().toISOString();
  await mf.setOptions(options(reset));
  await (await runtime()).deviceSession();
  assert.equal(await messages(), 0);
  assert.equal((await (await runtime()).memories({ undated: true })).memories.length, 44);

  await talk();
  await mf.setOptions(options(reset));
  assert.equal(await messages(), said);
});
