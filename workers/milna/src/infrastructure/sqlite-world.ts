import { migrateWorld } from "./migrations/index.js";
import { rememberApple, type Memory, type TaggedMemory } from "../domain/memory.js";
import type { ChatActivity, ChatFact } from "../application/chat-context.js";
import { DEMO_RULES_VERSION, type Checkpoint, type InitialWorld, type WorldStorage } from "../application/world.js";
import {
  type BreakfastRules, type BreakfastState,
} from "../domain/breakfast.js";
import { advanceLife } from "../domain/life.js";
import type { RoutineActivity, RoutineState } from "../domain/routine.js";
import { learnPreference } from "../domain/experience.js";
import type { Fact } from "../application/conversation.js";
import { realTime, worldTime, type RealTime, type WorldTime } from "../domain/time.js";

interface StoredCommit extends Record<string, SqlStorageValue> {
  world_id: string;
  id: number;
  simulated_to: number;
  committed_at: number;
  rng_state: number;
}

export class SqliteWorld implements WorldStorage {
  constructor(private readonly storage: DurableObjectStorage) {
    migrateWorld(storage);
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
        `INSERT INTO simulation_commits (id, world_id, simulated_from, simulated_to, committed_at, rng_state, rules_version)
          VALUES (1, ?, ?, ?, ?, ?, ?)`,
        worldId, initial.simulatedTo, initial.simulatedTo, committedAt, initial.rngState, DEMO_RULES_VERSION,
      );
      // Persist the fixture inputs with the first commit. Older demo worlds
      // have no such snapshot and keep the state they already recorded.
      sql.exec("INSERT INTO simulation_fixtures VALUES (1, ?, ?)", initial.fixture.id, JSON.stringify(initial.fixture));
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
      sql.exec(`INSERT INTO simulation_commits (world_id, simulated_from, simulated_to, committed_at, rng_state, rules_version)
        VALUES (?, ?, ?, ?, ?, ?)`,
      checkpoint.worldId, checkpoint.simulatedTo, target, now, checkpoint.rngState, DEMO_RULES_VERSION);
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
