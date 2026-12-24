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
import { milnaKnowledge } from "../.build/test/config/early-memories.mjs";
import { worldTime } from "../.build/test/domain/time.mjs";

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
    const model = { provider: "ollama", model: "fixture", async complete({ payload, system }) {
      return { output: { mode: "reply", period: "childhood", text: "架空の返答", usedFactIds: [], claims: [], memoryQueries: [], ...complete(payload, system) },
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
      if (!payload.memories) return { intent: "memory", mode: "search" };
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
  const reply = await conversation(store)("宇宙に行ったときのこと覚えてる？", payload => !payload.memories
    ? { intent: "memory", text: "ロケットに乗ったよ。" } : { memory: "none" });
  assert.equal(reply.text, "え、忘れちゃった！");
});

test("an unanswerable question about the past still reaches the early memories", async t => {
  const { store } = world(t);
  const reply = await conversation(store)("けんかしたことある？", payload => !payload.memories
    ? { intent: "unknown", period: "any" } : { memory: payload.memories.find(memory => memory.text.startsWith("レノとけんか")).id });
  assert.match(reply.text, /^レノとけんかした/);
});

test("family questions are answered from what Milna knows", async t => {
  const { store } = world(t);
  const reply = await conversation(store)("お父さんは何をしてる人？", payload => ({
    intent: "self", period: "any", usedFactIds: !payload.known ? [] : [payload.known.find(fact => fact.text.startsWith("お父さん")).id],
  }));
  assert.equal(reply.text, "お父さんのアルノは、エラの機器の技術者だよ。");
  assert.equal(reply.model.calls.length, 2);
});

test("her birthday is answered from what Milna knows", async t => {
  const { store } = world(t);
  const reply = await conversation(store)("ミルナの誕生日はいつ？", payload => ({
    intent: "self", period: "any", usedFactIds: !payload.known ? [] : [payload.known.find(fact => fact.text.startsWith("誕生日")).id],
  }));
  assert.equal(reply.text, "誕生日は9月12日だよ。");
});

test("she knows who leads her country", async t => {
  const { store } = world(t);
  const reply = await conversation(store)("王様はだれ？", payload => ({
    intent: "self", period: "any", usedFactIds: !payload.known ? [] : [payload.known.find(fact => fact.text.startsWith("王様")).id],
  }));
  assert.equal(reply.text, "王様はレイル王だよ。");
});

test("she knows today's date, the calendar and money", async t => {
  const { store } = world(t);
  const ask = (text, starts) => conversation(store)(text, payload => ({
    intent: "self", period: "any", usedFactIds: !payload.known ? [] : [payload.known.find(fact => fact.text.startsWith(starts)).id],
  }));
  // Day 350 of 2026 (17 December, a Thursday) is the 21st of the twelfth month.
  assert.equal(await ask("今日は何日？", "今日は").then(reply => reply.text), "今日は共暦2460年の12月21日、森の日だよ。");
  assert.equal(await ask("お金の単位は？", "お金").then(reply => reply.text), "お金の単位はベミだよ。");
});

test("the date names the year-end days", () => {
  const known = day => milnaKnowledge(worldTime(day * 86400 + 43200)).find(text => text.startsWith("今日は"));
  assert.equal(known(360), "今日は共暦2460年の年渡りの振り返りの日、小月の日だよ。");
  assert.match(known(364), /年渡りの迎光の日/);
});

test("she speaks two years older than her age", async t => {
  const { store } = world(t);
  const prompts = [];
  await conversation(store)("こんにちは！", (payload, prompt) => { prompts.push(prompt); return { intent: "social", period: "any", text: "こんにちは！", usedFactIds: [] }; });
  assert.match(prompts[0] ?? "", /8歳のミルナ。話し方と考え方は10歳くらい/);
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
    let result = await (await runtime()).deviceChat({ deviceId, conversationId, requestId, text: "こんにちは！" });
    for (let i = 0; i < 100 && result.status !== "completed"; i++) {
      await new Promise(resolve => setTimeout(resolve, 50));
      result = await (await runtime()).chatResult(deviceId, requestId);
    }
    assert.equal(result.status, "completed");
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

test("Milna asks back, but not three times in a row, about private matters, or after goodbye", async t => {
  const { store } = world(t);
  const ask = conversation(store);
  const say = (text, question, extra = {}) => ask(text, () => ({ intent: "social", period: "today", text: "そうなんだ！", ask: question, ...extra }));
  assert.equal((await say("木のぼりしたよ", "木のぼり、好き？")).text, "そうなんだ！\n木のぼり、好き？");
  assert.equal((await say("うん", "木のぼり、好き？")).text, "そうなんだ！", "the same question is not repeated");
  assert.equal((await say("すき", "どんな木にのぼるの？")).text, "そうなんだ！\nどんな木にのぼるの？");
  assert.equal((await say("大きい木", "あなたは、高いところ、こわくない?")).text, "そうなんだ！\n高いところ、こわくない？");
  assert.equal((await say("こわくない", "ほかには何してあそぶ？")).text, "そうなんだ！");
  for (const question of ["お名前は？", "どこに住んでるの？", "ひみつを教えて？", "〇〇ちゃんは何がすき？", "教えてほしいな"]) {
    assert.equal((await say("うん", question)).text, "そうなんだ！", question);
  }
  assert.equal((await say("おやすみ、またね", "明日は何するの？")).text, "そうなんだ！");
});

test("what the child tells is answered as talk, not looked up as Milna's past", async t => {
  const { store } = world(t);
  const ask = conversation(store);
  for (const text of ["けんかばっかり", "カレー", "おしろ！", "夏休みに行ったよ", "すきなどうぶつはねこだよ", "うどん食べた"]) {
    const reply = await ask(text, () => ({ intent: "social", text: "そうなんだね。" }));
    assert.equal(reply.text, "そうなんだね。");
    assert.equal(reply.model.calls.length, 1);
  }
  // A short answer cannot be taken for a question, even by the model's mistake.
  let intents;
  const told = modelRuntimeConversation({ provider: "ollama", model: "fixture", async complete({ schema }) {
    intents = schema.properties.intent.enum;
    return { output: { intent: "social", text: "うん。", ask: "", claims: [] }, inputTokens: 1, outputTokens: 1 };
  } });
  const now = Date.now(), stamp = now.toString(16).padStart(12, "0");
  const requestId = `${stamp.slice(0, 8)}-${stamp.slice(8)}-7${randomUUID().slice(15)}`;
  store.acceptConversation(worldId, { deviceId: randomUUID(), conversationId: randomUUID(), requestId, text: "いちごのやつ" }, start, now);
  await driveRuntime(store, worldId, start, "conversation", told);
  assert.deepEqual(intents, ["social", "support"]);
});

test("a question about what she has done is answered from her memories, not offhand", async t => {
  const { store } = world(t);
  const reply = await conversation(store)("けんかしたことある？", payload => !payload.memories
    ? { intent: "social", text: "一度もないよ。" } : { memory: payload.memories.find(memory => memory.text.startsWith("レノとけんか")).id });
  assert.match(reply.text, /^レノとけんかした/);
});

test("the answer to the meeting question becomes her friend's nickname, and can be corrected", async t => {
  const { store } = world(t);
  const deviceId = randomUUID(), conversationId = randomUUID();
  const id = () => {
    const stamp = Date.now().toString(16).padStart(12, "0");
    return `${stamp.slice(0, 8)}-${stamp.slice(8)}-7${randomUUID().slice(15)}`;
  };
  const seen = [];
  const talk = async (text, output, asked) => {
    const requestId = id();
    const now = Date.now();
    if (asked) {
      const lease = store.beginTranscription(worldId, { deviceId, conversationId, requestId, asked: "nickname" }, "a".repeat(64), now);
      store.acceptTranscript(worldId, lease, text, start, now + 1);
    } else store.acceptConversation(worldId, { deviceId, conversationId, requestId, text }, start, now);
    const model = { provider: "ollama", model: "fixture", async complete({ payload, system }) {
      seen.push({ payload, system });
      return { output: { period: "any", usedFactIds: [], claims: [], ...output }, inputTokens: 1, outputTokens: 1 };
    } };
    await driveRuntime(store, worldId, start, "conversation", modelRuntimeConversation(model));
    return store.conversationResult(deviceId, requestId).reply;
  };
  const answer = await talk("りん", { intent: "social", text: "りんちゃん、よろしくね！",
    claims: [{ subject: "相手", predicate: "呼び名", value: "りん", sourceSpan: "りん" }] }, true);
  assert.equal(answer.text, "りんちゃん、よろしくね！");
  // The model read the device's question just before the answer.
  const asked = seen[0].payload.recent.at(-1);
  assert.deepEqual([asked.kind, asked.text], ["outgoing", "ねえ、あなたのこと、なんてよんだらいい？"]);
  await talk("こんにちは！", { intent: "social", text: "こんにちは！" });
  assert.match(seen[1].system, /友達の呼び名は『りん』/);
  await talk("ちがうよ、まるまるだよ", { intent: "social", text: "まるまるちゃん、よろしくね！",
    claims: [{ subject: "相手", predicate: "名前", value: "まるまる", sourceSpan: "まるまる", correct: true }] });
  await talk("こんにちは！", { intent: "social", text: "こんにちは！" });
  assert.match(seen[3].system, /友達の呼び名は『まるまる』/);
});

test("words that are not a name are not kept as a nickname", async t => {
  const { store } = world(t);
  const reply = await conversation(store)("ないしょだよ。何が好き？", () => ({ intent: "social", text: "そっか！",
    claims: [{ subject: "相手", predicate: "呼び名", value: "ないしょだよ。何が好き？", sourceSpan: "ないしょだよ。何が好き？" }] }));
  assert.equal(reply.text.startsWith("そっか！"), true);
});
