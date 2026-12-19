import assert from "node:assert/strict";
import { SqliteRuntime } from "../.build/test/infrastructure/sqlite-runtime.mjs";

export function repositoryStorage(db) {
  return {
    sql: {
      exec(query, ...args) {
        if (!args.length && /^\s*(CREATE TABLE|ALTER TABLE)/i.test(query)) {
          db.exec(query);
          return { toArray: () => [] };
        }
        const statement = db.prepare(query);
        if (statement.columns().length) return {
          toArray: () => statement.all(...args).map(row => ({ ...row })),
          one: () => {
            const all = statement.all(...args);
            assert.equal(all.length, 1);
            return { ...all[0] };
          },
        };
        statement.run(...args);
        return { toArray: () => [] };
      },
    },
    transactionSync(callback) {
      db.exec("BEGIN");
      try {
        const result = callback();
        db.exec("COMMIT");
        return result;
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
  };
}

export function repository(db) {
  return new SqliteRuntime(repositoryStorage(db));
}

