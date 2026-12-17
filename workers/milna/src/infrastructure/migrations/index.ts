import world from "./0001-world.js";
import breakfast from "./0002-breakfast.js";
import routine from "./0003-routine.js";
import learning from "./0004-learning.js";
import sleep from "./0005-sleep.js";
import memory from "./0006-memory.js";
import chat from "./0007-chat.js";
import conversationKnowledge from "./0009-conversation-knowledge.js";
import rulesVersion from "./0010-rules-version.js";
import simulationFixture from "./0011-simulation-fixture.js";

const migrations = [
  [1, world], [2, breakfast], [3, routine], [4, learning], [5, sleep], [6, memory],
  [7, chat], [9, conversationKnowledge], [10, rulesVersion],
  [11, simulationFixture],
] as const;

export function migrateWorld(storage: Pick<DurableObjectStorage, "sql" | "transactionSync">) {
  storage.transactionSync(() => {
    const { sql } = storage;
    sql.exec("CREATE TABLE IF NOT EXISTS schema_version (version INTEGER PRIMARY KEY)");
    const versions = sql.exec<{ version: number }>("SELECT version FROM schema_version").toArray();
    const initialVersion = versions[0]?.version ?? 0;
    if (versions.length > 1 ||
        (versions.length === 1 && initialVersion !== 8 && !migrations.some(([version]) => version === initialVersion))) {
      throw new Error("Unsupported world schema");
    }

    let current = initialVersion;
    for (const [version, apply] of migrations) {
      if (version <= current) continue;
      apply(sql, current);
      if (current === 0) sql.exec("INSERT INTO schema_version VALUES (?)", version);
      else sql.exec("UPDATE schema_version SET version = ?", version);
      current = version;
    }
  });
}
