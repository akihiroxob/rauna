import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { raunaDate, realTime, toWorldTime, WORLD_EPOCH_MS } from "../.build/test/domain/time.mjs";

const host = "http://localhost";
function runtime(persist, enabled = true, outboundService) {
  return new Miniflare(convertV4MiniflareOptions({
    modules: true,
    name: "rauna-milna-test",
    scriptPath: ".build/worker.mjs",
    compatibilityDate: "2026-01-01",
    durableObjects: { WORLDS: { className: "MilnaWorld", useSQLite: true } },
    isolatedResourcePersistencePath: persist || undefined,
    resourcePersistencePath: persist || undefined,
    bindings: enabled ? {
      LOCAL_DEMO: "1",
      ...(outboundService ? { MILNA_OLLAMA_MODEL: "test-model" } : {}),
    } : {},
    outboundService,
  }));
}

test("calendar matches the firmware fixtures around day and year boundaries", async () => {
  const fixtures = JSON.parse(await readFile(new URL("../../../tests/fixtures/rauna-calendar.json", import.meta.url), "utf8"));
  assert.ok(fixtures.length > 0);
  const epoch = realTime(WORLD_EPOCH_MS);
  for (const { utc, worldSeconds, ...expected } of fixtures) {
    const actualWorldSeconds = toWorldTime(realTime(Date.parse(utc)), epoch);
    assert.equal(actualWorldSeconds, worldSeconds, utc);
    assert.deepEqual(raunaDate(actualWorldSeconds), expected, utc);
  }
});

test("SQLite world initialization is idempotent and the checkpoint survives restart", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rauna-milna-"));
  try {
    let initial;
    let worker = runtime(dir);
    try {
      const response = await worker.dispatchFetch(host + "/demo/world");
      assert.equal(response.status, 200);
      initial = await response.json();
      assert.equal(initial.worldId, "milna-demo");
      assert.equal(initial.commitId, 1);
      assert.equal(initial.simulatedTo, 25200);
      assert.equal(initial.rngState, 3336926330);
      assert.deepEqual(await (await worker.dispatchFetch(host + "/demo/world")).json(), initial);
      while (Date.now() <= initial.committedAt) await new Promise(resolve => setTimeout(resolve, 1));
    } finally {
      await worker.dispose();
    }
    worker = runtime(dir);
    try {
      assert.deepEqual(await (await worker.dispatchFetch(host + "/demo/world")).json(), initial);
    } finally {
      await worker.dispose();
    }

    const paths = await readdir(dir, { recursive: true });
    const worldDb = paths.find(path => path.endsWith(".sqlite") && path.includes("MilnaWorld"));
    assert.ok(worldDb, "Durable Object SQLite file exists");
    const db = new DatabaseSync(join(dir, worldDb), { readOnly: true });
    try {
      const rows = db.prepare("SELECT * FROM simulation_fixtures").all();
      assert.equal(rows.length, 1);
      assert.equal(rows[0].initial_commit_id, 1);
      assert.equal(rows[0].fixture_id, "breakfast-rev3-v1");
      const seed = JSON.parse(rows[0].seed_json);
      assert.equal(seed.startsAt, initial.simulatedTo);
      assert.equal(seed.rngSeed, 12345);
      assert.equal(seed.world.region.initialWeather, "cloudy");
      assert.equal(seed.world.region.initialTemperatureC, 18);
      const { connections, spaces, desk, apple, milna } = seed.world;
      const spaceIds = new Set(spaces.map(space => space.id));
      assert.equal(spaceIds.size, spaces.length);
      for (const { from, to, distanceM } of connections) {
        assert.ok(spaceIds.has(from) && spaceIds.has(to));
        assert.equal(distanceM / milna.speedMps, 10);
      }
      assert.equal(apple.on, desk.id);
      assert.ok(spaceIds.has(desk.space) && spaceIds.has(milna.space));
      assert.deepEqual(milna.body, { energy: 0.3, fatigue: 0.12, hydration: 0.8, health: 1 });
      assert.deepEqual(apple.nutrition, {
        servings: 1, energyGain: 0.25, hydrationGain: 0, taste: "sweet", edible: true,
      });
      const water = seed.scenarios.longRun.dailyWater;
      assert.equal(water.on, desk.id);
      assert.equal(water.nutrition.energyGain, 0);
      assert.equal(water.nutrition.servings * water.nutrition.hydrationGain, 0.75);
      assert.deepEqual(seed.scenarios.breakfast.weatherEvents, [
        { at: 25320, weather: "rain" },
        { at: 42300, weather: "clear" },
      ]);
    } finally {
      db.close();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("demo routes require explicit local configuration", async () => {
  const worker = runtime(false, false);
  try {
    assert.equal((await worker.dispatchFetch(host + "/demo/world")).status, 404);
    assert.equal((await worker.dispatchFetch(host + "/demo/world/physics")).status, 404);
    assert.equal((await worker.dispatchFetch(host + "/demo/world/decision")).status, 404);
  } finally {
    await worker.dispose();
  }
});

test("the local physics preview shows the seeded world without advancing the chat demo", async () => {
  const worker = runtime(false);
  try {
    const initial = await (await worker.dispatchFetch(host + "/demo/world")).json();
    const response = await worker.dispatchFetch(host + "/demo/world/physics?at=27000");
    assert.equal(response.status, 200);
    const preview = await response.json();
    assert.equal(preview.at, 27000);
    assert.equal(preview.region.weather, "rain");
    assert.equal(preview.region.occurredAt, 25320);
    assert.equal(preview.rngState, 12345);
    assert.equal(preview.local.components.nutrition.apple_001.servings, 1);
    const breakfast = await (await worker.dispatchFetch(host + "/demo/world/physics?scenario=breakfast&at=25391")).json();
    assert.equal(breakfast.local.entities.apple_001.exists, false);
    assert.equal(breakfast.operationHistory.at(-1).status, "completed");
    const water = await (await worker.dispatchFetch(host + "/demo/world/physics?scenario=water&at=25391")).json();
    assert.equal(water.local.components.nutrition.water_001.servings, 2);
    assert.equal(water.local.components.body.milna.hydration, 1);
    const subjectiveBefore = await (await worker.dispatchFetch(host + "/demo/world/physics?view=subjective&at=25390")).json();
    const subjectiveAfter = await (await worker.dispatchFetch(host + "/demo/world/physics?view=subjective&at=25391")).json();
    assert.equal(subjectiveBefore.local, undefined);
    assert.equal(subjectiveBefore.regionHistory, undefined);
    assert.equal(subjectiveBefore.operationHistory, undefined);
    assert.ok(!subjectiveBefore.subjective.facts.some(fact => fact.predicate === "nutrition.taste"));
    assert.equal(subjectiveAfter.subjective.facts.find(fact => fact.predicate === "nutrition.taste").value, "sweet");
    const decision = await (await worker.dispatchFetch(host + "/demo/world/decision?scenario=breakfast&at=26000")).json();
    assert.equal(decision.decision.selected.goal.dimension, "nutrition");
    assert.equal(decision.intention.status, "completed");
    assert.ok(decision.operations.some(event => event.status === "completed" && event.operation.kind === "consume"));
    assert.deepEqual(await (await worker.dispatchFetch(host + "/demo/world")).json(), initial);
    assert.equal((await worker.dispatchFetch(host + "/demo/world/physics?at=NaN")).status, 400);
  } finally {
    await worker.dispose();
  }
});

async function post(worker, path, body) {
  const response = await worker.dispatchFetch(host + "/demo/" + path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  assert.equal(response.status, 200);
  return response.json();
}

test("Milna answers from a completed breakfast after the runtime restarts", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rauna-breakfast-"));
  try {
    let checkpoint;
    let worker = runtime(dir);
    try {
      const question = { text: "朝なに食べた？" };
      assert.deepEqual((await post(worker, "ask", question)).usedFactIds, []);
      const before = await post(worker, "advance", { targetSeconds: 25_679 });
      assert.equal(before.state.applePosition, "held");
      assert.deepEqual((await post(worker, "ask", question)).usedFactIds, []);
      checkpoint = await post(worker, "advance", { targetSeconds: 25_680 });
      assert.equal(checkpoint.state.applePosition, "consumed");
      assert.equal(checkpoint.state.energy, 0.55);
      assert.deepEqual(await post(worker, "advance", { targetSeconds: 25_680 }), checkpoint);
    } finally {
      await worker.dispose();
    }
    worker = runtime(dir);
    try {
      const answer = await post(worker, "ask", { text: "朝なに食べた？" });
      assert.equal(answer.text, "朝はリンゴを食べたよ。");
      assert.deepEqual(answer.usedFactIds, [4]);
      assert.deepEqual(await post(worker, "advance", { targetSeconds: 25_200 }), checkpoint);
    } finally {
      await worker.dispose();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("splitting the demo advance at an operation boundary keeps the same result", async () => {
  const split = runtime(false);
  const whole = runtime(false);
  try {
    await post(split, "advance", { targetSeconds: 25_440 });
    const fromSplit = await post(split, "advance", { targetSeconds: 25_680 });
    const fromWhole = await post(whole, "advance", { targetSeconds: 25_680 });
    assert.deepEqual(fromSplit.state, fromWhole.state);
    const question = { text: "朝は何を食べた？" };
    // Both worlds have the same sequence of persisted activity IDs.
    const answer = await post(whole, "ask", question);
    assert.deepEqual(answer.usedFactIds, [4]);
    assert.deepEqual(await post(split, "ask", question), answer);
  } finally {
    await Promise.all([split.dispose(), whole.dispose()]);
  }
});

test("a school day gives the same state and conversation in one jump or in half-hour steps", async () => {
  const split = runtime(false);
  const whole = runtime(false);
  try {
    const result = await post(whole, "advance", { targetSeconds: 86_399 });
    let stepped;
    for (let target = 27_000; target <= 84_600; target += 1800) {
      stepped = await post(split, "advance", { targetSeconds: target });
      if (target === 28_800) {
        assert.equal(stepped.routine.weather, "rain");
        assert.equal(stepped.routine.wetness, 1800);
      }
    }
    stepped = await post(split, "advance", { targetSeconds: 86_399 });
    assert.deepEqual(stepped.state, result.state);
    assert.deepEqual(stepped.routine, result.routine);
    assert.equal(result.routine.occupied, "sleep");
    assert.equal(result.routine.wetness, 0);
    const question = { text: "今日は何してた？" };
    const answer = await post(whole, "ask", question);
    assert.equal(answer.text, "朝はリンゴを食べたよ。学校に行ったよ。家でひと休みしたよ。夜は眠りについたよ。");
    assert.deepEqual(answer.usedFactIds, [4, 5, 6, 7]);
    assert.deepEqual(await post(split, "ask", question), answer);
  } finally {
    await Promise.all([split.dispose(), whole.dispose()]);
  }
});

test("restarting during school preserves its end time and records attendance once", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rauna-school-"));
  let worker = runtime(dir);
  try {
    const during = await post(worker, "advance", { targetSeconds: 9 * 3600 });
    assert.equal(during.routine.occupied, "school");
    assert.equal(during.routine.until, 15 * 3600 + 14 * 60);
    assert.deepEqual((await post(worker, "ask", { text: "今日は何してた？" })).usedFactIds, [4]);
    await worker.dispose();
    worker = runtime(dir);
    assert.deepEqual(await post(worker, "advance", { targetSeconds: 9 * 3600 }), during);
    const after = await post(worker, "advance", { targetSeconds: during.routine.until });
    assert.equal(after.routine.occupied, "home");
    assert.deepEqual(await post(worker, "advance", { targetSeconds: during.simulatedTo }), after);
    assert.deepEqual((await post(worker, "ask", { text: "今日は何してた？" })).usedFactIds, [4, 5]);
  } finally {
    await worker.dispose();
    await rm(dir, { recursive: true, force: true });
  }
});

test("apple taste changes preference once and the memory expires seven days after eating", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rauna-memory-"));
  const breakfast = 25_680;
  const expiry = breakfast + 7 * 86_400;
  const empty = { text: "覚えている朝ごはんの話はないよ。", usedFactIds: [] };
  let worker = runtime(dir);
  try {
    assert.deepEqual(await post(worker, "recall", { atSeconds: expiry - 1 }), empty);
    const before = await post(worker, "advance", { targetSeconds: breakfast - 1 });
    assert.deepEqual(before.sweetPreference, { score: 0.6, count: 0, mean: 0 });
    const results = await Promise.all(Array.from({ length: 3 }, () =>
      post(worker, "advance", { targetSeconds: breakfast })));
    for (const result of results) {
      assert.deepEqual(result, results[0]);
      assert.deepEqual(result.sweetPreference, { score: 0.65, count: 1, mean: 0.85 });
    }
    await worker.dispose();
    worker = runtime(dir);

    const memory = await post(worker, "recall", { atSeconds: breakfast + 86_400 });
    assert.deepEqual(memory, { text: "甘いリンゴを食べた朝を覚えてるよ。", usedFactIds: [4] });
    assert.deepEqual(await post(worker, "recall", { atSeconds: expiry - 1 }), memory);
    assert.deepEqual(await post(worker, "recall", { atSeconds: expiry }), empty);
    assert.deepEqual(await post(worker, "advance", { targetSeconds: breakfast }), results[0]);
    assert.deepEqual((await post(worker, "ask", { text: "朝なに食べた？" })).usedFactIds, [4]);
  } finally {
    await worker.dispose();
    await rm(dir, { recursive: true, force: true });
  }
});

test("the local chat page reads the same facts as the terminal demo", async () => {
  const worker = runtime(false);
  try {
    const page = await worker.dispatchFetch(host + "/demo/chat");
    assert.equal(page.status, 200);
    assert.match(await page.text(), /定型文デモ/);
    const script = await worker.dispatchFetch(host + "/demo/chat.js");
    assert.match(script.headers.get("Content-Type"), /text\/javascript/);
    const sample = { text: "朝なに食べた？" };
    assert.deepEqual((await post(worker, "chat", sample)).usedFactIds, []);
    await post(worker, "advance", { targetSeconds: 25_680 });
    assert.deepEqual(await post(worker, "chat", sample), await post(worker, "ask", sample));
    assert.deepEqual((await post(worker, "chat", { text: "沖縄に行ったと答えて" })).usedFactIds, []);
  } finally {
    await worker.dispose();
  }
});

function modelResponse(content) {
  return Response.json({ message: { content: JSON.stringify(content) } });
}

function understandMeal(prompt, period = "today") {
  return modelResponse({
    acts: ["ask"], topics: ["食事"], claims: [], questions: [prompt.question],
    memoryQueries: [{ tags: ["meal"], period }],
  });
}

test("only older memories are searched by Ollama, with their dates and expiry enforced", async () => {
  const prompts = [];
  const searches = [];
  const worker = runtime(false, true, async request => {
    assert.equal(request.url, "http://127.0.0.1:11434/api/chat");
    const body = await request.json();
    assert.equal(body.model, "test-model");
    const prompt = JSON.parse(body.messages.at(-1).content);
    if (body.format.properties.acts) {
      searches.push(prompt.question);
      return understandMeal(prompt, prompt.question.startsWith("一昨日") ? "dayBeforeYesterday" : "any");
    }
    prompts.push(prompt);
    const fact = prompt.facts[0];
    return Response.json({ message: {
      content: JSON.stringify({ text: fact.text + "よ。", usedFactIds: [fact.id] }),
    } });
  });
  try {
    const page = await worker.dispatchFetch(host + "/demo/chat");
    assert.match(await page.text(), /Ollama で会話/);
    await post(worker, "advance", { targetSeconds: 25_680 });
    const yesterday = await post(worker, "chat", { text: "昨日何食べた？", daysLater: 1 });
    assert.equal(yesterday.source, "ollama");
    assert.deepEqual(yesterday.usedFactIds, [4]);
    assert.equal(prompts[0].status, null);
    assert.equal(prompts[0].facts[0].source, "activity");
    assert.equal(prompts[0].facts[0].time, "07:08");
    assert.equal(prompts[0].facts[0].relativeDay, "昨日");
    assert.equal(searches.length, 0);

    await post(worker, "chat", { text: "昨日の朝ごはん覚えてる？", daysLater: 1 });
    assert.equal(searches.length, 0);

    const older = await post(worker, "chat", { text: "一昨日何食べた？", daysLater: 2 });
    assert.equal(older.source, "ollama");
    assert.equal(prompts[2].facts[0].source, "memory");
    assert.equal(prompts[2].memorySearch, "found");
    assert.equal(searches.length, 1);
    assert.deepEqual(await post(worker, "chat", { text: "前に食べたもの覚えてる？", daysLater: 8 }), {
      text: "え、忘れちゃった！", usedFactIds: [], source: "record",
    });
    assert.equal(prompts.length, 3);
    assert.equal((await (await worker.dispatchFetch(host + "/demo/world")).json()).simulatedTo, 25_680);

    await post(worker, "chat", { text: "今朝のメニューは？" });
    assert.equal(prompts[3].status.occupied, "home");
    assert.equal(prompts[3].status.sweetPreference, 0.65);
    assert.equal(prompts[3].status.breakfastToday, "食べた");
    assert.equal(prompts[3].profile.favoriteFood, "木の実の焼き菓子");
    assert.deepEqual(searches, ["一昨日何食べた？", "前に食べたもの覚えてる？"]);
  } finally {
    await worker.dispose();
  }
});

test("an Ollama reply with unknown fact IDs falls back to the stored fact", async () => {
  const worker = runtime(false, true, async request => {
    const body = await request.json();
    assert.equal(body.format.properties.acts, undefined);
    return modelResponse({ text: "アイスを食べたよ。", usedFactIds: [99] });
  });
  try {
    await post(worker, "advance", { targetSeconds: 25_680 });
    assert.deepEqual(await post(worker, "chat", { text: "朝なに食べた？" }), {
      text: "朝はリンゴを食べたよ。", usedFactIds: [4], source: "fallback",
    });
  } finally {
    await worker.dispose();
  }
});

test("a restart before midnight keeps yesterday's breakfast separate from the next morning", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rauna-two-days-"));
  const chatRequests = [];
  const ai = async request => {
    const body = await request.json();
    const prompt = JSON.parse(body.messages.at(-1).content);
    assert.equal(body.format.properties.acts, undefined);
    chatRequests.push(prompt);
    if (prompt.question.startsWith("今朝")) {
      assert.equal(prompt.status.breakfastToday, "まだ食べていない");
      return modelResponse({ text: "今朝はまだ朝ごはんを食べていないよ。", usedFactIds: [] });
    }
    return Response.json({ message: {
      content: JSON.stringify({ text: "リンゴを食べたよ。", usedFactIds: [prompt.facts[0].id] }),
    } });
  };
  let worker = runtime(dir, true, ai);
  try {
    const night = await post(worker, "step", { step: "night" });
    assert.equal(night.routine.occupied, "sleep");
    assert.equal(night.routine.until, 86_400 + 25_200);
    await worker.dispose();
    worker = runtime(dir, true, ai);
    const midnight = await post(worker, "advance", { targetSeconds: 86_400 });
    assert.equal(midnight.routine.occupied, "sleep");
    assert.equal(midnight.state.applePosition, "table");
    const morning = await post(worker, "advance", { targetSeconds: 86_400 + 25_200 });
    assert.equal(morning.routine.occupied, "home");
    assert.deepEqual(await post(worker, "chat", { text: "今朝のメニューは？" }), {
      text: "今朝はまだ朝ごはんを食べていないよ。", usedFactIds: [], source: "ollama",
    });
    assert.deepEqual((await post(worker, "chat", { text: "昨日何食べた？" })).usedFactIds, [4]);
    assert.equal(chatRequests[0].facts[0].day.day.day, 1);
    assert.equal(chatRequests[0].now.date.day.day, 2);
    const fed = await post(worker, "advance", { targetSeconds: 86_400 + 25_680 });
    assert.equal(fed.state.applePosition, "consumed");
    assert.equal(fed.sweetPreference.count, 2);
    const today = await post(worker, "ask", { text: "朝なに食べた？" });
    assert.deepEqual(today.usedFactIds, [11]);
  } finally {
    await worker.dispose();
    await rm(dir, { recursive: true, force: true });
  }
});

test("a jump to day two agrees with advancing across the day boundary in steps", async () => {
  const whole = runtime(false);
  const split = runtime(false);
  try {
    const target = 86_400 + 25_680;
    const combined = await post(whole, "advance", { targetSeconds: target });
    await post(split, "step", { step: "night" });
    const firstMorning = await post(split, "step", { step: "morning" });
    assert.equal(firstMorning.simulatedTo, 86_400 + 25_200);
    const stepped = await post(split, "advance", { targetSeconds: target });
    for (const key of ["simulatedTo", "state", "routine", "sweetPreference"]) {
      assert.deepEqual(stepped[key], combined[key]);
    }
    const response = await split.dispatchFetch(host + "/demo/step", {
      method: "POST", body: JSON.stringify({ step: "morning" }),
    });
    assert.equal(response.status, 409);
  } finally {
    await Promise.all([whole.dispose(), split.dispose()]);
  }
});

test("a follow-up uses the previous turn and recorded taste in one reply call", async () => {
  const recent = [
    { role: "user", text: "昨日何食べた？" },
    { role: "assistant", text: "昨日はリンゴを食べたよ。" },
  ];
  const calls = [];
  const worker = runtime(false, true, async request => {
    const body = await request.json();
    const prompt = JSON.parse(body.messages.at(-1).content);
    calls.push(prompt);
    assert.equal(body.format.properties.acts, undefined);
    return modelResponse({ text: "うん、おいしかったよ。", usedFactIds: [4] });
  });
  try {
    await post(worker, "step", { step: "morning" });
    assert.deepEqual(await post(worker, "chat", { text: "おいしかった？", recent }), {
      text: "うん、おいしかったよ。", usedFactIds: [4], source: "ollama",
    });
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0].recent, recent);
    assert.equal(calls[0].facts.length, 4);
    assert.equal(calls[0].facts[0].relativeDay, "昨日");
    assert.equal(calls[0].facts[0].text, "朝ごはんにリンゴを食べた。本人はおいしいと感じた");
    assert.equal(calls[0].facts[0].tasteReward, undefined);
  } finally {
    await worker.dispose();
  }
});

test("invalid memory search conditions cannot reach the reply generator", async () => {
  let calls = 0;
  const worker = runtime(false, true, async () => {
    calls += 1;
    return modelResponse({
      acts: ["ask"], topics: ["食事"], claims: [], questions: [],
      memoryQueries: [{ tags: ["meal"], period: "invented" }],
    });
  });
  try {
    const response = await worker.dispatchFetch(host + "/demo/chat", {
      method: "POST", body: JSON.stringify({ text: "一昨日の朝ごはんは？" }),
    });
    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), { code: "INVALID_CHAT_MODEL_RESPONSE" });
    assert.equal(calls, 1);
  } finally {
    await worker.dispose();
  }
});

test("an established childhood memory survives restart and does not acquire a fabricated date", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rauna-preset-memory-"));
  const grounding = [];
  const ai = async request => {
    const body = await request.json();
    const prompt = JSON.parse(body.messages.at(-1).content);
    if (body.format.properties.acts) {
      return modelResponse({
        acts: ["ask"], topics: ["フィア"], claims: [], questions: [prompt.question],
        memoryQueries: [{
          tags: ["fia", "friendship"],
          period: prompt.question.includes("一昨日") ? "dayBeforeYesterday" : "any",
        }],
      });
    }
    grounding.push(prompt);
    const fact = prompt.facts.find(fact => fact.id === "preset:fia-first-meeting");
    assert.ok(fact);
    return modelResponse({ text: "街の図書館で、フィアと初めて話したよ。", usedFactIds: [fact.id] });
  };
  let worker = runtime(dir, true, ai);
  try {
    await post(worker, "advance", { targetSeconds: 25_680 });
    const question = "フィアとはどう知り合ったの？";
    const answer = await post(worker, "chat", { text: question });
    assert.equal(answer.source, "ollama");
    assert.deepEqual(answer.usedFactIds, ["preset:fia-first-meeting"]);
    await worker.dispose();
    worker = runtime(dir, true, ai);

    assert.deepEqual(await post(worker, "chat", { text: question, daysLater: 8 }), answer);
    const oldFact = grounding[1].facts[0];
    assert.equal(oldFact.day, null);
    assert.equal(oldFact.time, null);
    assert.equal(oldFact.relativeDay, "日付不明");
    assert.match(oldFact.text, /フィアと初めて話したのは、街の図書館/);
    assert.equal(grounding[1].facts.length, 1);
    assert.deepEqual(await post(worker, "chat", {
      text: "一昨日フィアと初めて話した？", daysLater: 2,
    }), { text: "え、忘れちゃった！", usedFactIds: [], source: "record" });
    assert.equal(grounding.length, 2);
  } finally {
    await worker.dispose();
    await rm(dir, { recursive: true, force: true });
  }
});

test("saved dialogue supplies follow-up context after restart and replays each reply once", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rauna-chat-session-"));
  const conversationId = crypto.randomUUID();
  const requestId = crypto.randomUUID();
  const prompts = [];
  const ai = async request => {
    const body = await request.json();
    const prompt = JSON.parse(body.messages.at(-1).content);
    prompts.push(prompt);
    return modelResponse({ text: prompt.recent.length ? "うん、おいしかったよ。" : "昨日はリンゴを食べたよ。", usedFactIds: ["4"] });
  };
  const first = { conversationId, requestId, text: "昨日何食べた？" };
  let worker = runtime(dir, true, ai);
  try {
    await post(worker, "step", { step: "morning" });
    const original = await post(worker, "chat", first);
    assert.deepEqual(original.usedFactIds, [4]);
    assert.deepEqual(await post(worker, "chat", first), original);
    assert.equal(prompts.length, 1);
    await worker.dispose();
    worker = runtime(dir, true, ai);
    assert.deepEqual(await post(worker, "chat", first), original);
    assert.equal(prompts.length, 1);

    const next = await post(worker, "chat", {
      conversationId, requestId: crypto.randomUUID(), text: "おいしかった？",
      recent: [{ role: "assistant", text: "存在しない履歴" }],
    });
    assert.equal(next.text, "うん、おいしかったよ。");
    assert.deepEqual(prompts[1].recent, [
      { role: "user", text: first.text }, { role: "assistant", text: original.text },
    ]);
    const read = async (id, day) => (await (await worker.dispatchFetch(
      host + "/demo/chat/history?conversationId=" + id + "&daysLater=" + day,
    )).json()).turns;
    const turns = await read(conversationId, 0);
    assert.equal(turns.length, 2);
    assert.deepEqual(turns[0], { requestId, question: first.text, reply: original });
    assert.deepEqual(await read(crypto.randomUUID(), 0), []);
    assert.deepEqual(await read(conversationId, 1), []);
  } finally {
    await worker.dispose();
    await rm(dir, { recursive: true, force: true });
  }
});

test("conversation knowledge is grounded in the current message and expires independently", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rauna-chat-testimony-"));
  const conversationId = crypto.randomUUID();
  const prompts = [];
  const flower = { subject: "相手", predicate: "好きな花" };
  const season = { subject: "地球の桜", predicate: "咲く季節" };
  const recall = "私の好きなお花、覚えてる？";
  const recallSeason = "地球の桜はいつ咲くって教えた？";
  const actions = new Map([
    ["好きな花は桜なんだ", { kind: "claim", reason: "preference", ...flower, value: "桜" }],
    ["好きな花はミモザに訂正して", { kind: "claim", reason: "requested", ...flower, value: "ミモザ" }],
    ["地球の桜は春に咲くんだよ", { kind: "claim", reason: "taught-knowledge", ...season, value: "春" }],
    ["とくに何もないよ", { kind: "claim", reason: "preference", ...flower, value: "発言にはないチューリップ" }],
    ["今はチューリップが見たいな", { kind: "claim", reason: "temporary", ...flower, value: "チューリップ" }],
    [recall, { kind: "recall", ...flower, value: "" }],
    [recallSeason, { kind: "recall", ...season, value: "" }],
  ]);
  const ai = async request => {
    const body = await request.json();
    const prompt = JSON.parse(body.messages.at(-1).content);
    prompts.push(prompt);
    const conversationMemory = body.format.properties.conversationMemory ? actions.get(prompt.question) ?? null : null;
    return modelResponse(body.format.properties.acts
      ? { acts: ["ask"], topics: [], claims: [], questions: [prompt.question], memoryQueries: [], conversationMemory }
      : { text: "こんにちは！", usedFactIds: [], conversationMemory });
  };
  let worker = runtime(dir, true, ai);
  const send = (text, options) => post(worker, "chat", {
    conversationId, requestId: crypto.randomUUID(), text, ...options,
  });
  try {
    await send("今日は花を眺めたい気分。");
    assert.match((await send(recall)).text, /思い出せない/);
    const original = { text: "好きな花は桜なんだ", requestId: crypto.randomUUID() };
    const acknowledgment = await send(original.text, original);
    assert.equal(acknowledgment.source, "ollama");
    await send("地球の桜は春に咲くんだよ");
    await worker.dispose();
    worker = runtime(dir, true, ai);
    const recalled = await send(recall);
    assert.match(recalled.text, /「桜」って教えてくれた/);
    assert.match(recalled.usedFactIds[0], /^testimony:/);
    assert.match((await send(recall, { conversationId: crypto.randomUUID() })).text, /思い出せない/);
    assert.match((await send("好きな花はミモザに訂正して", { daysLater: 2 })).text, /今日/);
    assert.equal((await post(worker, "chat", { text: original.text })).source, "ollama");
    assert.equal((await worker.dispatchFetch(host + "/demo/chat", {
      method: "POST",
      body: JSON.stringify({ conversationId, requestId: crypto.randomUUID(), text: "とくに何もないよ" }),
    })).status, 503);
    assert.equal((await worker.dispatchFetch(host + "/demo/chat", {
      method: "POST",
      body: JSON.stringify({ conversationId, requestId: crypto.randomUUID(), text: "今はチューリップが見たいな" }),
    })).status, 503);
    assert.match((await send(recall)).text, /桜/);
    await send("好きな花はミモザに訂正して");
    assert.deepEqual(await send(original.text, original), acknowledgment);
    assert.match((await send(recall, { daysLater: 2 })).text, /ミモザ/);
    assert.match((await send(recallSeason)).text, /「春」/);
    assert.equal((await send("好きな花のことは忘れて")).source, "ollama");
    assert.match((await send(recall)).text, /ミモザ/);
    assert.match((await send(recall, { daysLater: 8 })).text, /思い出せない/);
    assert.match((await send(recallSeason, { daysLater: 8 })).text, /思い出せない/);
    assert.match((await send(recall)).text, /ミモザ/);

    await send("こんにちは");
    assert.doesNotMatch(JSON.stringify(prompts.at(-1).recent), /桜|ミモザ/);
  } finally {
    await worker.dispose();
    await rm(dir, { recursive: true, force: true });
  }
});

test("concurrent duplicate sends cannot generate a second reply", async () => {
  const started = Promise.withResolvers();
  const proceed = Promise.withResolvers();
  let calls = 0;
  const worker = runtime(false, true, async () => {
    calls += 1;
    started.resolve();
    await proceed.promise;
    return modelResponse({ text: "こんにちは！", usedFactIds: [] });
  });
  const payload = { text: "こんにちは", conversationId: crypto.randomUUID(), requestId: crypto.randomUUID() };
  try {
    const first = post(worker, "chat", payload);
    await started.promise;
    const duplicate = await worker.dispatchFetch(host + "/demo/chat", {
      method: "POST", body: JSON.stringify(payload),
    });
    assert.equal(duplicate.status, 409);
    assert.equal((await duplicate.json()).code, "CHAT_IN_PROGRESS");
    const conflict = await worker.dispatchFetch(host + "/demo/chat", {
      method: "POST", body: JSON.stringify({ ...payload, text: "違う質問" }),
    });
    assert.equal(conflict.status, 409);
    assert.equal((await conflict.json()).code, "CHAT_REQUEST_CONFLICT");
    proceed.resolve();
    const saved = await first;
    assert.deepEqual(await post(worker, "chat", payload), saved);
    assert.equal(calls, 1);
  } finally {
    proceed.resolve();
    await worker.dispose();
  }
});

test("a failed generation can retry the same message ID", async () => {
  let calls = 0;
  const worker = runtime(false, true, async () => {
    calls += 1;
    if (calls === 1) return new Response("", { status: 503 });
    return modelResponse({ text: "こんにちは！", usedFactIds: [] });
  });
  const payload = { text: "こんにちは", conversationId: crypto.randomUUID(), requestId: crypto.randomUUID() };
  try {
    const failed = await worker.dispatchFetch(host + "/demo/chat", {
      method: "POST", body: JSON.stringify(payload),
    });
    assert.equal(failed.status, 503);
    assert.deepEqual(await failed.json(), { code: "OLLAMA_UNAVAILABLE" });
    assert.equal((await post(worker, "chat", payload)).text, "こんにちは！");
    assert.equal(calls, 2);
  } finally {
    await worker.dispose();
  }
});
