import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { raunaDate, realTime, toWorldTime, WORLD_EPOCH_MS } from "../.build/time.mjs";

const host = "http://localhost";
function runtime(persist, enabled = true) {
  return new Miniflare(convertV4MiniflareOptions({
    modules: true,
    name: "rauna-milna-test",
    scriptPath: ".build/worker.mjs",
    compatibilityDate: "2026-01-01",
    durableObjects: { WORLDS: { className: "MilnaWorld", useSQLite: true } },
    isolatedResourcePersistencePath: persist || undefined,
    resourcePersistencePath: persist || undefined,
    bindings: enabled ? { LOCAL_DEMO: "1" } : {},
  }));
}

test("calendar preserves the firmware year boundary and extra day", () => {
  const epoch = realTime(WORLD_EPOCH_MS);
  for (const [instant, expected] of [
    ["2025-12-31T15:00:00Z", { year: 2460, day: { kind: "month", month: 1, day: 1 } }],
    ["2026-12-31T14:59:59Z", { year: 2460, day: { kind: "year-end", day: 5 } }],
    ["2026-12-31T15:00:00Z", { year: 2461, day: { kind: "month", month: 1, day: 1 } }],
    ["2028-12-25T15:00:00Z", { year: 2462, day: { kind: "extra" } }],
    ["2028-12-26T15:00:00Z", { year: 2462, day: { kind: "year-end", day: 1 } }],
  ]) {
    assert.deepEqual(raunaDate(toWorldTime(realTime(Date.parse(instant)), epoch)), expected);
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
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("demo routes require explicit local configuration", async () => {
  const worker = runtime(false, false);
  try {
    assert.equal((await worker.dispatchFetch(host + "/demo/world")).status, 404);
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
