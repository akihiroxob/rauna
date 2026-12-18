import { DurableObject } from "cloudflare:workers";
import type { MemoryQuery } from "../domain/runtime-memory.js";
import { runtimeWorldId } from "../application/runtime-config.js";
import { ConversationConflict } from "./runtime-conversation-storage.js";
import { driveRuntime } from "./runtime-driver.js";
import { runtimeConversationAdapter, type RuntimeModelEnv } from "./runtime-model-config.js";
import type { ConversationInput } from "../application/runtime-conversation.js";
import { subjectiveState } from "../domain/subjective-state.js";
import { realTime, worldTime } from "../domain/time.js";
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

  async alarm() {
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
