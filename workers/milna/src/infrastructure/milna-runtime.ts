import { DurableObject } from "cloudflare:workers";
import type { MemoryQuery } from "../domain/runtime-memory.js";
import { runtimeWorldId } from "../application/runtime-config.js";
import { ConversationConflict } from "./runtime-conversation-storage.js";
import { driveRuntime } from "./runtime-driver.js";
import { runtimeConversationAdapter, type RuntimeModelEnv } from "./runtime-model-config.js";
import type { ConversationInput } from "../application/runtime-conversation.js";
import { subjectiveState } from "../domain/subjective-state.js";
import { breakfastSeed } from "../config/breakfast-seed.js";
import { spaceOf } from "../domain/local-world.js";
import { daySeconds, WORLD_EPOCH_MS, realTime, worldTime } from "../domain/time.js";
import { SqliteRuntime, type RuntimeTrigger, type StoredRuntime } from "./sqlite-runtime.js";

// The new life simulation has its own SQLite-backed world. The existing chat
// demo keeps its previous storage and API until the conversation integration.
export class MilnaRuntime extends DurableObject<RuntimeModelEnv> {
  private readonly repository = new SqliteRuntime(this.ctx.storage);

  private present(stored: StoredRuntime, processedEvents = 0) {
    const { state, config, checkpoint } = stored;
    return {
      ...checkpoint, caughtUp: checkpoint.phase === "settled" && checkpoint.simulatedTo >= checkpoint.requestedTarget, processedEvents,
      subjective: subjectiveState(state.belief, { ...config.prior, preferences: state.preferences }, checkpoint.simulatedTo),
      region: state.execution.region, local: state.execution.local,
      running: state.execution.running, intention: state.intention, commitments: state.commitments,
      cognition: { emotions: state.emotions, satisfaction: state.satisfaction, statistics: state.learning.stats },
    };
  }

  async status() {
    const stored = this.repository.open(runtimeWorldId, realTime(Date.now()));
    // Recover even if an earlier invocation stopped after committing but before
    // it could register the recovery alarm.
    await this.scheduleIfNeeded(stored);
    return this.present(stored);
  }

  async advance(targetSeconds: number, trigger: RuntimeTrigger) {
    const { stored, processedEvents } = await driveRuntime(this.repository, runtimeWorldId, worldTime(targetSeconds), trigger, runtimeConversationAdapter(this.env),
      expiresAt => this.ensureAlarmAt(expiresAt + 100));
    await this.scheduleIfNeeded(stored);
    return this.present(stored, processedEvents);
  }

  private async scheduleIfNeeded(stored: StoredRuntime) {
    const pending = this.repository.nextConversation(runtimeWorldId);
    if (!pending && stored.checkpoint.phase === "settled" && stored.checkpoint.simulatedTo >= stored.checkpoint.requestedTarget) return;
    const now = Date.now();
    const desired = pending?.status === "processing" && pending.leaseUntil && pending.leaseUntil > now
      ? pending.leaseUntil + 100 : now + 100;
    await this.ensureAlarmAt(desired);
  }

  private async ensureAlarmAt(desired: number) {
    const scheduled = await this.ctx.storage.getAlarm();
    if (scheduled === null || scheduled <= Date.now() || scheduled > desired) await this.ctx.storage.setAlarm(desired);
  }

  private deviceTarget(now: number) {
    const target = worldTime(Math.max(breakfastSeed.startsAt, Math.floor((now - WORLD_EPOCH_MS) / 1000)));
    const dayOffset = Math.max(0, Math.floor((target - breakfastSeed.startsAt) / daySeconds) * daySeconds);
    this.repository.open(runtimeWorldId, realTime(now), dayOffset);
    return target;
  }

  async deviceSession() {
    await this.ctx.storage.put("device-clock", true);
    const worldNow = this.deviceTarget(Date.now());
    await this.ensureAlarmAt(Date.now() + 30 * 60_000);
    await this.advance(worldNow, "device_open");
    const stored = this.repository.open(runtimeWorldId, realTime(Date.now()));
    await this.ensureAlarmAt(Date.now() + 30 * 60_000);
    const { state, checkpoint } = stored;
    const location = spaceOf(state.execution.local, state.belief.agentId);
    const sleeping = state.execution.running?.operation.kind === "rest" &&
      state.commitments.some(item => item.purpose === "sleep" && item.status === "active" && item.locationId === location);
    return { worldNow, cursor: checkpoint.simulatedTo, caughtUp: checkpoint.phase === "settled" && checkpoint.simulatedTo >= worldNow,
      location, activity: sleeping ? "sleep" : state.execution.running?.operation.kind ?? "idle",
      emotions: state.emotions, phase: checkpoint.phase };
  }

  async deviceChat(input: ConversationInput) {
    await this.ctx.storage.put("device-clock", true);
    const result = await this.chat(input, this.deviceTarget(Date.now()));
    await this.ensureAlarmAt(Date.now() + 30 * 60_000);
    return result;
  }

  async alarm() {
    if (await this.ctx.storage.get("device-clock")) {
      await this.deviceSession();
      return;
    }
    const stored = this.repository.open(runtimeWorldId, realTime(Date.now()));
    if (stored.checkpoint.simulatedTo < stored.checkpoint.requestedTarget ||
        stored.checkpoint.phase === "conversation_barrier" || this.repository.nextConversation(runtimeWorldId)) {
      await this.advance(stored.checkpoint.requestedTarget, "recovery");
    }
  }

  async chat(input: ConversationInput, targetSeconds?: number) {
    const now = realTime(Date.now());
    const stored = this.repository.open(runtimeWorldId, now);
    const desired = targetSeconds === undefined ? stored.checkpoint.simulatedTo : worldTime(targetSeconds);
    // Register the input before advancing; it can be earlier than an existing
    // catch-up target and must fence that simulation at its own effective time.
    let event;
    try { event = this.repository.acceptConversation(runtimeWorldId, input, desired, now); }
    catch (error) { if (error instanceof ConversationConflict) return { code: error.code }; throw error; }
    if (event.status === "pending" || event.status === "processing") {
      await this.scheduleIfNeeded(this.repository.open(runtimeWorldId, realTime(Date.now())));
      await this.advance(desired, "conversation");
    }
    return this.chatResult(input.deviceId, input.requestId);
  }

  async chatResult(deviceId: string, requestId: string) {
    const result = this.repository.conversationResult(deviceId, requestId);
    if (!result) return null;
    if (result.status === "pending" || result.status === "processing") {
      await this.scheduleIfNeeded(this.repository.open(runtimeWorldId, realTime(Date.now())));
    }
    return { requestId, status: result.status, occurredAt: result.at, reply: result.reply, errorCode: result.errorCode };
  }

  chatHistory(deviceId: string, conversationId: string) {
    return this.repository.conversationHistory(runtimeWorldId, deviceId, conversationId, realTime(Date.now()));
  }

  memories(query: MemoryQuery) {
    const stored = this.repository.open(runtimeWorldId, realTime(Date.now()));
    return { simulatedTo: stored.checkpoint.simulatedTo,
      memories: this.repository.memories(stored.state.belief.agentId, query, stored.checkpoint.simulatedTo) };
  }

  activities(limit: number, offset: number) {
    const stored = this.repository.open(runtimeWorldId, realTime(Date.now()));
    return { simulatedTo: stored.checkpoint.simulatedTo, activities: this.repository.activities(limit, offset) };
  }
}
