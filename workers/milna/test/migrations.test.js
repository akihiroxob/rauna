import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { migrateWorld } from "../.build/test/infrastructure/migrations/index.mjs";

test("v9 upgrade rolls back on failure and keeps existing world data on retry", t => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  db.exec(`
    CREATE TABLE schema_version (version INTEGER PRIMARY KEY);
    INSERT INTO schema_version VALUES (9);
    CREATE TABLE simulation_commits (
      id INTEGER PRIMARY KEY, world_id TEXT, simulated_from INTEGER,
      simulated_to INTEGER, committed_at INTEGER, rng_state INTEGER
    );
    INSERT INTO simulation_commits VALUES (1, 'milna-demo', 25200, 25680, 12345, 17);
    CREATE TABLE agent_activities (id INTEGER PRIMARY KEY, kind TEXT);
    INSERT INTO agent_activities VALUES (4, 'consume');
    CREATE TABLE memories (id TEXT PRIMARY KEY, summary TEXT);
    INSERT INTO memories VALUES ('activity:4', 'リンゴ');
    CREATE TABLE demo_chat_turns (sequence INTEGER PRIMARY KEY, question TEXT);
    INSERT INTO demo_chat_turns VALUES (1, '朝なに食べた？');
    CREATE TRIGGER deny_version_update BEFORE UPDATE ON schema_version BEGIN
      SELECT RAISE(ABORT, 'test migration failure');
    END;
  `);
  const storage = {
    sql: { exec: (sql, ...params) => {
      const statement = db.prepare(sql);
      if (statement.columns().length) return { toArray: () => statement.all(...params) };
      statement.run(...params);
    } },
    transactionSync(callback) {
      db.exec("BEGIN");
      try {
        callback();
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
  };
  assert.throws(() => migrateWorld(storage), /test migration failure/);
  assert.equal(db.prepare("SELECT version FROM schema_version").get().version, 9);
  assert.throws(() => db.prepare("SELECT rules_version FROM simulation_commits"), /no such column/);

  db.exec("DROP TRIGGER deny_version_update");
  migrateWorld(storage);
  migrateWorld(storage);
  assert.equal(db.prepare("SELECT version FROM schema_version").get().version, 11);
  assert.equal(db.prepare("SELECT COUNT(*) AS total FROM simulation_fixtures").get().total, 0);
  assert.deepEqual(db.prepare("SELECT simulated_to, rng_state, rules_version FROM simulation_commits").all()
    .map(row => ({ ...row })), [{ simulated_to: 25680, rng_state: 17, rules_version: null }]);
  assert.equal(db.prepare("SELECT kind FROM agent_activities").get().kind, "consume");
  assert.equal(db.prepare("SELECT summary FROM memories").get().summary, "リンゴ");
  assert.equal(db.prepare("SELECT question FROM demo_chat_turns").get().question, "朝なに食べた？");
});
