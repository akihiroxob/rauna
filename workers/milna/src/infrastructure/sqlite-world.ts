import { createChatSchema, createConversationMemorySchema } from "./sqlite-chat.js";
import { firstMeetingWithFia, rememberApple, type Memory, type TaggedMemory } from "../domain/memory.js";
import type { ChatActivity, ChatFact } from "../application/chat-context.js";
import type { Checkpoint, InitialWorld, WorldStorage } from "../application/world.js";
import {
  initialBreakfast, type BreakfastRules, type BreakfastState,
} from "../domain/breakfast.js";
import { advanceLife } from "../domain/life.js";
import type { RoutineActivity, RoutineState } from "../domain/routine.js";
import { initialSweetPreference, learnPreference } from "../domain/experience.js";
import type { Fact } from "../application/conversation.js";
import { daySeconds, realTime, worldTime, type RealTime, type WorldTime } from "../domain/time.js";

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
      const version = versions[0]?.version ?? 0;
      if (version === 0) {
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
      }
      if (versions.length > 1 || version < 0 || version > 9) {
        throw new Error("Unsupported world schema");
      }
      if (version < 2) {
        sql.exec(`CREATE TABLE breakfast_state (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          location TEXT NOT NULL CHECK (location IN ('bedroom', 'kitchen')),
          apple_position TEXT NOT NULL CHECK (apple_position IN ('table', 'held', 'consumed')),
          noticed_apple INTEGER NOT NULL CHECK (noticed_apple IN (0, 1)),
          energy REAL NOT NULL CHECK (energy BETWEEN 0 AND 1)
        )`);
        sql.exec(`CREATE TABLE agent_activities (
          id INTEGER PRIMARY KEY,
          occurred_at INTEGER NOT NULL,
          kind TEXT NOT NULL CHECK (kind IN ('move', 'observe', 'grasp', 'consume')),
          commit_id INTEGER NOT NULL REFERENCES simulation_commits(id),
          UNIQUE (occurred_at, kind)
        )`);
        // A world created before the breakfast simulation starts from the same fixture.
        sql.exec(
          "INSERT INTO breakfast_state VALUES (1, ?, ?, ?, ?)",
          initialBreakfast.location, initialBreakfast.applePosition,
          Number(initialBreakfast.noticedApple), initialBreakfast.energy,
        );
        sql.exec("UPDATE schema_version SET version = 2");
      }
      if (version < 3) {
        sql.exec(`CREATE TABLE routine_state (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          occupied TEXT NOT NULL CHECK (occupied IN ('home', 'school', 'rest', 'sleep')),
          until_time INTEGER,
          wetness INTEGER NOT NULL CHECK (wetness BETWEEN 0 AND 3600),
          fatigue INTEGER NOT NULL CHECK (fatigue BETWEEN 0 AND 43200),
          CHECK ((occupied = 'home') = (until_time IS NULL))
        )`);
        sql.exec("INSERT INTO routine_state VALUES (1, 'home', NULL, 0, 0)");
        sql.exec("ALTER TABLE agent_activities RENAME TO breakfast_activities_v2");
        sql.exec(`CREATE TABLE agent_activities (
          id INTEGER PRIMARY KEY,
          occurred_at INTEGER NOT NULL,
          kind TEXT NOT NULL CHECK (kind IN ('move', 'observe', 'grasp', 'consume', 'school', 'rest', 'sleep')),
          commit_id INTEGER NOT NULL REFERENCES simulation_commits(id),
          UNIQUE (occurred_at, kind)
        )`);
        sql.exec("INSERT INTO agent_activities SELECT id, occurred_at, kind, commit_id FROM breakfast_activities_v2");
        sql.exec("DROP TABLE breakfast_activities_v2");
        sql.exec("UPDATE schema_version SET version = 3");
      }
      if (version < 4) {
        sql.exec(`CREATE TABLE learned_experiences (
          activity_id INTEGER PRIMARY KEY REFERENCES agent_activities(id),
          feature TEXT NOT NULL CHECK (feature = 'taste:sweet'),
          reward REAL NOT NULL CHECK (reward BETWEEN -1 AND 1)
        )`);
        sql.exec(`CREATE TABLE agent_preferences (
          feature TEXT PRIMARY KEY,
          score REAL NOT NULL CHECK (score BETWEEN -1 AND 1),
          count INTEGER NOT NULL CHECK (count >= 0),
          mean REAL NOT NULL CHECK (mean BETWEEN -1 AND 1)
        )`);
        sql.exec(
          "INSERT INTO agent_preferences VALUES ('taste:sweet', ?, ?, ?)",
          initialSweetPreference.score, initialSweetPreference.count, initialSweetPreference.mean,
        );
        sql.exec(`CREATE TABLE memories (
          id INTEGER PRIMARY KEY,
          kind TEXT NOT NULL CHECK (kind = 'sweet-apple'),
          occurred_at INTEGER NOT NULL,
          expires_at INTEGER NOT NULL CHECK (expires_at > occurred_at)
        )`);
        sql.exec("UPDATE schema_version SET version = 4");
      }
      if (version < 5) {
        // Existing first-day saves used midnight as the sleep end while the
        // demo stopped before that boundary. Keep the recorded sleep intact.
        sql.exec("UPDATE routine_state SET until_time = ? WHERE occupied = 'sleep' AND until_time = ?",
          daySeconds + 7 * 3600, daySeconds);
        sql.exec("UPDATE schema_version SET version = 5");
      }
      if (version < 6) {
        sql.exec("ALTER TABLE memories RENAME TO meal_memories_v5");
        sql.exec(`CREATE TABLE memories (
          id TEXT NOT NULL PRIMARY KEY,
          activity_id INTEGER UNIQUE,
          occurred_at INTEGER CHECK (occurred_at >= 0),
          expires_at INTEGER CHECK (expires_at > occurred_at),
          summary TEXT NOT NULL CHECK (length(summary) > 0),
          CHECK (expires_at IS NULL OR occurred_at IS NOT NULL)
        )`);
        sql.exec(`CREATE TABLE memory_tags (
          memory_id TEXT NOT NULL REFERENCES memories(id) ON DELETE CASCADE,
          tag TEXT NOT NULL,
          PRIMARY KEY (memory_id, tag)
        )`);
        sql.exec("CREATE INDEX memory_tags_by_tag ON memory_tags (tag, memory_id)");
        sql.exec(`INSERT INTO memories
          SELECT 'activity:' || id, id, occurred_at, expires_at, '甘いリンゴを朝ごはんに食べたことを覚えている'
          FROM meal_memories_v5`);
        sql.exec("INSERT INTO memory_tags SELECT id, 'meal' FROM memories");
        sql.exec("DROP TABLE meal_memories_v5");
        this.saveMemory(firstMeetingWithFia);
        sql.exec("UPDATE schema_version SET version = 6");
      }
      if (version < 7) {
        createChatSchema(sql);
        sql.exec("UPDATE schema_version SET version = 7");
      }
      if (version < 9) {
        createConversationMemorySchema(sql, version === 8);
        sql.exec("UPDATE schema_version SET version = 9");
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

  advance(checkpoint: Checkpoint, target: WorldTime, now: RealTime, rules: BreakfastRules) {
    const sql = this.storage.sql;
    return this.storage.transactionSync(() => {
      const { location, apple_position, noticed_apple, energy } = sql.exec<{
        location: BreakfastState["location"];
        apple_position: BreakfastState["applePosition"];
        noticed_apple: number;
        energy: number;
      }>("SELECT location, apple_position, noticed_apple, energy FROM breakfast_state WHERE id = 1").one();
      const current = { location, applePosition: apple_position, noticedApple: noticed_apple === 1, energy };
      const { occupied, until_time, wetness, fatigue } = sql.exec<{
        occupied: RoutineState["occupied"];
        until_time: number | null;
        wetness: number;
        fatigue: number;
      }>("SELECT occupied, until_time, wetness, fatigue FROM routine_state WHERE id = 1").one();
      const { weather } = sql.exec<{ weather: RoutineState["weather"] }>(
        "SELECT weather FROM world_region_states ORDER BY occurred_at DESC LIMIT 1",
      ).one();
      const routine = {
        occupied, until: until_time === null ? null : worldTime(until_time), wetness, weather, fatigue,
      };
      if (target <= checkpoint.simulatedTo) {
        return { ...checkpoint, state: current, routine, sweetPreference: this.sweetPreference() };
      }

      const day = advanceLife(current, routine, checkpoint.simulatedTo, target, rules);
      const { state } = day;
      sql.exec("INSERT INTO simulation_commits (world_id, simulated_from, simulated_to, committed_at, rng_state) VALUES (?, ?, ?, ?, ?)",
        checkpoint.worldId, checkpoint.simulatedTo, target, now, checkpoint.rngState);
      const { id: commitId } = sql.exec<{ id: number }>("SELECT last_insert_rowid() AS id").one();
      sql.exec("UPDATE breakfast_state SET location = ?, apple_position = ?, noticed_apple = ?, energy = ? WHERE id = 1",
        state.location, state.applePosition, Number(state.noticedApple), state.energy);
      sql.exec("UPDATE routine_state SET occupied = ?, until_time = ?, wetness = ?, fatigue = ? WHERE id = 1",
        day.routine.occupied, day.routine.until, day.routine.wetness, day.routine.fatigue);
      for (const change of day.weather) {
        sql.exec("INSERT INTO world_region_states VALUES (?, ?)", change.occurredAt, change.weather);
      }
      for (const event of day.activities) {
        const { id } = sql.exec<{ id: number }>(
          "INSERT INTO agent_activities (occurred_at, kind, commit_id) VALUES (?, ?, ?) RETURNING id",
          event.occurredAt, event.kind, commitId,
        ).one();
        if ("tasteReward" in event && event.tasteReward !== undefined) {
          this.learnAppleTaste(id, event.occurredAt, event.tasteReward);
        }
      }
      return {
        ...checkpoint, commitId, committedAt: now, simulatedTo: target, state,
        routine: day.routine, sweetPreference: this.sweetPreference(),
      };
    });
  }

  sweetPreference() {
    return this.storage.sql.exec<{ score: number; count: number; mean: number }>(
      "SELECT score, count, mean FROM agent_preferences WHERE feature = 'taste:sweet'",
    ).one();
  }

  // Called inside advance's transaction, together with the corresponding activity.
  private learnAppleTaste(activityId: number, at: WorldTime, reward: number) {
    const sql = this.storage.sql;
    const next = learnPreference(this.sweetPreference(), reward);
    const applied = sql.exec(
      "INSERT INTO learned_experiences VALUES (?, 'taste:sweet', ?) ON CONFLICT(activity_id) DO NOTHING",
      activityId, reward,
    );
    if (applied.rowsWritten === 0) return;
    sql.exec("UPDATE agent_preferences SET score = ?, count = ?, mean = ? WHERE feature = 'taste:sweet'",
      next.score, next.count, next.mean);
    this.saveMemory(rememberApple(activityId, at));
  }

  private saveMemory(memory: TaggedMemory) {
    const sql = this.storage.sql;
    sql.exec("INSERT INTO memories (id, activity_id, occurred_at, expires_at, summary) VALUES (?, ?, ?, ?, ?)",
      memory.id, memory.activityId, memory.occurredAt, memory.expiresAt, memory.text);
    for (const tag of memory.tags) {
      sql.exec("INSERT INTO memory_tags (memory_id, tag) VALUES (?, ?)", memory.id, tag);
    }
  }

  recallApple(at: WorldTime): Memory | undefined {
    return this.recallMemories(at, 0, at, ["meal"], 1)[0];
  }

  recallMemories(
    at: WorldTime, from: number | undefined, through: number | undefined, tags: readonly string[], limit: number,
  ): Memory[] {
    // A guessed date never matches a dated question. An undated query can recall either kind.
    const range = from === undefined && through === undefined ? "1 = 1" : "occurred_at BETWEEN ? AND ?";
    const bounds = from === undefined && through === undefined ? [] : [from ?? 0, Math.min(through ?? at, at)];
    const tagChecks = tags.map(() =>
      "EXISTS (SELECT 1 FROM memory_tags WHERE memory_id = m.id AND tag = ?)").join(" AND ");
    return this.storage.sql.exec<{
      id: string; activity_id: number | null; occurred_at: number | null; expires_at: number | null; summary: string;
    }>(
      `SELECT id, activity_id, occurred_at, expires_at, summary FROM memories AS m
       WHERE (occurred_at IS NULL OR occurred_at <= ?) AND (expires_at IS NULL OR expires_at > ?)
         AND NOT EXISTS (SELECT 1 FROM conversation_knowledge WHERE memory_id = m.id)
         AND ${range}${tagChecks ? " AND " + tagChecks : ""}
       ORDER BY occurred_at DESC, id LIMIT ?`,
      at, at, ...bounds, ...tags, limit,
    ).toArray().map(row => ({
      id: row.id, activityId: row.activity_id, text: row.summary,
      occurredAt: row.occurred_at === null ? null : worldTime(row.occurred_at),
      expiresAt: row.expires_at === null ? null : worldTime(row.expires_at),
    }));
  }

  chatActivities(from: number, through: number, limit: number): ChatFact[] {
    const descriptions: Record<ChatActivity, string> = {
      consume: "朝ごはんにリンゴを食べた",
      school: "学校へ行った",
      rest: "家でひと休みした",
      sleep: "夜、眠りについた",
    };
    return this.storage.sql.exec<{
      id: number; occurred_at: number; kind: ChatActivity; reward: number | null;
    }>(
      `SELECT a.id, a.occurred_at, a.kind, e.reward FROM agent_activities AS a
       LEFT JOIN learned_experiences AS e ON e.activity_id = a.id
       WHERE a.occurred_at BETWEEN ? AND ? AND a.kind IN ('consume', 'school', 'rest', 'sleep')
       ORDER BY a.occurred_at DESC, a.id DESC LIMIT ?`,
      from, through, limit,
    ).toArray().reverse().map(row => ({
      id: row.id, source: "activity", kind: row.kind, at: worldTime(row.occurred_at),
      text: descriptions[row.kind] + (
        row.reward === null || row.reward === 0 ? "" : row.reward > 0
          ? "。本人はおいしいと感じた" : "。本人の口には合わなかった"
      ),
    }));
  }

  completedBreakfast(from: number, through: WorldTime): Fact | undefined {
    const row = this.storage.sql.exec<{ id: number; occurred_at: number }>(
      "SELECT id, occurred_at FROM agent_activities WHERE kind = 'consume' AND occurred_at BETWEEN ? AND ? ORDER BY occurred_at DESC LIMIT 1",
      from, through,
    ).toArray()[0];
    return row && { id: row.id, occurredAt: worldTime(row.occurred_at), kind: "consume" };
  }

  routineActivities(from: number, through: WorldTime): { id: number; kind: RoutineActivity }[] {
    return this.storage.sql.exec<{ id: number; kind: RoutineActivity }>(
      "SELECT id, kind FROM agent_activities WHERE kind IN ('school', 'rest', 'sleep') AND occurred_at BETWEEN ? AND ? ORDER BY occurred_at, id",
      from, through,
    ).toArray();
  }
}
