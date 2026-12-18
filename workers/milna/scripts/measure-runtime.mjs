// T40: run the real simulation and SQLite repository against a disposable
// database. Accumulate action counts before retention removes older records.
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { advanceRuntime, initializeRuntime, runtimeBudget } from "../.build/test/application/simulation-runtime.mjs";
import { runtimeSeed } from "../.build/test/application/runtime-config.mjs";
import { withRelations } from "../.build/test/domain/local-world.mjs";
import { repository } from "./local-runtime-store.mjs";

const days = Number(process.argv[2] ?? 365);
assert.ok(Number.isInteger(days) && days > 0);
const directory = mkdtempSync(join(tmpdir(), "rauna-t40-"));
const db = new DatabaseSync(join(directory, "world.sqlite"));
db.exec("PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA foreign_keys=ON");
const worldId = "milna-runtime-demo";
const start = 25200;
const day = 86400;
const store = repository(db);
const actions = {};
const meals = {};
let events = 0, batches = 0, maxBatchMs = 0;
let minBody = { energy: 1, hydration: 1, health: 1 };
const began = performance.now();
const ample = process.argv.includes("--ample");
if (ample) {
  const { state, config } = initializeRuntime(0, runtimeSeed({ apple_001: 8, water_001: 4 }));
  store.commit(worldId, null, config, state, state.execution.at, "seed", Date.now(), 1, 0);
}
let stored = store.open(worldId, Date.now());

function count(key, values) { values[key] = (values[key] ?? 0) + 1; }
function check(state) {
  withRelations(state.execution.local, state.execution.local.relations);
  for (const [id, body] of Object.entries(state.execution.local.components.body)) {
    for (const [key, value] of Object.entries(body)) {
      assert.ok(Number.isFinite(value) && value >= 0 && value <= 1, id + " " + key);
    }
  }
  for (const [key, value] of Object.entries(state.preferences)) assert.ok(Number.isFinite(value) && Math.abs(value) <= 1, key);
}
function measure(elapsedDays) {
  const countRows = (table) => db.prepare("SELECT count(*) AS n FROM " + table).get().n;
  const pageCount = db.prepare("PRAGMA page_count").get().page_count;
  const pageSize = db.prepare("PRAGMA page_size").get().page_size;
  const schedule = db.prepare("SELECT purpose,status,count(*) AS n FROM agent_commitments GROUP BY purpose,status ORDER BY purpose,status").all();
  const memory = db.prepare("SELECT type,count(*) AS n FROM memories GROUP BY type ORDER BY type").all();
  console.log(JSON.stringify({ days: elapsedDays, seconds: +((performance.now()-began)/1000).toFixed(2),
    batches, events, maxBatchMs: Math.round(maxBatchMs), dbBytes: pageCount * pageSize,
    cursor: stored.checkpoint.simulatedTo, body: stored.state.execution.local.components.body.milna, minBody,
    actions, meals, schedule, memory, preferences: stored.state.preferences,
    activities: countRows("agent_activities"), entities: countRows("entities"),
    beliefs: countRows("agent_belief_states"), supplies: countRows("runtime_supplies"),
    messages: countRows("messages") }));
}

try {
  for (let n = 1; n <= days; n++) {
    const target = start + n * day;
    while (stored.checkpoint.simulatedTo < target) {
      const batchStart = performance.now();
      const result = advanceRuntime(stored.state, stored.config, target, { maxEvents: runtimeBudget.events });
      assert.ok(result.state.execution.at > stored.checkpoint.simulatedTo, "cursor must advance");
      assert.ok(result.processedEvents <= runtimeBudget.events);
      check(result.state);
      const body = result.state.execution.local.components.body.milna;
      for (const key of Object.keys(minBody)) minBody[key] = Math.min(minBody[key], body[key]);
      for (const activity of result.state.activities) {
        if (activity.type !== "action" || activity.payload.status === "started") continue;
        count(activity.kind + ":" + activity.payload.status, actions);
        if (activity.kind === "consume" && activity.payload.status === "completed") count(activity.payload.targetLabel ?? "unknown", meals);
      }
      store.commit(worldId, stored.checkpoint.commitId, stored.config, result.state, target, "batch", Date.now(), result.processedEvents, 0);
      stored = store.open(worldId, Date.now());
      events += result.processedEvents;
      batches++;
      maxBatchMs = Math.max(maxBatchMs, performance.now() - batchStart);
    }
    assert.equal(stored.checkpoint.simulatedTo, target);
    if ([1, 7, 30, 365].includes(n) || n === days) measure(n);
    else if (n % 10 === 0) console.error("Reached day", n);
  }
  assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
  assert.equal(db.prepare("PRAGMA quick_check").get().quick_check, "ok");
} finally {
  db.close();
  rmSync(directory, { recursive: true, force: true });
}
