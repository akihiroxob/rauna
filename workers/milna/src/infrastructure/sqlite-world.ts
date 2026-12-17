import type { Checkpoint, InitialWorld, WorldStorage } from "../application/world.js";
import { realTime, worldTime, type RealTime } from "../domain/time.js";

interface StoredCommit extends Record<string, SqlStorageValue> {
  world_id: string;
  id: number;
  simulated_to: number;
  committed_at: number;
  rng_state: number;
}

export class SqliteWorld implements WorldStorage {
  constructor(private readonly storage: DurableObjectStorage) {
    storage.transactionSync(() => {
      const sql = storage.sql;
      sql.exec("CREATE TABLE IF NOT EXISTS schema_version (version INTEGER PRIMARY KEY)");
      const versions = sql.exec<{ version: number }>("SELECT version FROM schema_version").toArray();
      if (versions.length === 0) {
        sql.exec(`CREATE TABLE simulation_commits (
          id INTEGER PRIMARY KEY,
          world_id TEXT NOT NULL,
          simulated_from INTEGER NOT NULL CHECK (simulated_from >= 0),
          simulated_to INTEGER NOT NULL CHECK (simulated_to >= simulated_from),
          committed_at INTEGER NOT NULL,
          rng_state INTEGER NOT NULL CHECK (rng_state BETWEEN 1 AND 4294967295)
        )`);
        sql.exec(`CREATE TABLE world_region_states (
          occurred_at INTEGER PRIMARY KEY,
          weather TEXT NOT NULL CHECK (weather IN ('clear', 'rain'))
        )`);
        sql.exec("INSERT INTO schema_version VALUES (1)");
      } else if (versions.length !== 1 || versions[0].version !== 1) {
        throw new Error("Unsupported world schema");
      }
    });
  }

  initialize(worldId: string, initial: InitialWorld, committedAt: RealTime): Checkpoint {
    return this.storage.transactionSync(() => {
      const sql = this.storage.sql;
      const existing = sql.exec<StoredCommit>(
        "SELECT id, world_id, simulated_to, rng_state, committed_at FROM simulation_commits ORDER BY id DESC LIMIT 1",
      ).toArray()[0];
      if (existing) {
        if (existing.world_id !== worldId) throw new Error("World identifier mismatch");
        return {
          worldId,
          commitId: existing.id,
          committedAt: realTime(existing.committed_at),
          simulatedTo: worldTime(existing.simulated_to),
          rngState: existing.rng_state,
        };
      }
      sql.exec("INSERT INTO world_region_states VALUES (?, ?)", initial.simulatedTo, initial.weather);
      sql.exec(
        "INSERT INTO simulation_commits VALUES (1, ?, ?, ?, ?, ?)",
        worldId, initial.simulatedTo, initial.simulatedTo, committedAt, initial.rngState,
      );
      return { worldId, commitId: 1, committedAt, simulatedTo: initial.simulatedTo, rngState: initial.rngState };
    });
  }
}
