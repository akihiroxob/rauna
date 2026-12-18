import { DurableObject } from "cloudflare:workers";
import type { MemoryQuery } from "../domain/runtime-memory.js";
import { runtimeWorldId } from "../application/runtime-config.js";
import { advanceRuntime, runtimeBudget } from "../application/simulation-runtime.js";
import { subjectiveState } from "../domain/subjective-state.js";
import { realTime, worldTime } from "../domain/time.js";
import { SqliteRuntime, type RuntimeTrigger, type StoredRuntime } from "./sqlite-runtime.js";

// The new life simulation has its own SQLite-backed world. The existing chat
// demo keeps its previous storage and API until the conversation integration.
export class MilnaRuntime extends DurableObject {
  private readonly repository = new SqliteRuntime(this.ctx.storage);

  private present(stored: StoredRuntime, processedEvents = 0) {
    const { state, config, checkpoint } = stored;
    return {
      ...checkpoint, caughtUp: checkpoint.simulatedTo >= checkpoint.requestedTarget, processedEvents,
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
    if (stored.checkpoint.simulatedTo < stored.checkpoint.requestedTarget) await this.ensureAlarm();
    return this.present(stored);
  }

  async advance(targetSeconds: number, trigger: RuntimeTrigger) {
    const target = worldTime(targetSeconds);
    const started = performance.now();
    const stored = this.repository.open(runtimeWorldId, realTime(Date.now()));
    const requestedTarget = worldTime(Math.max(target, stored.checkpoint.requestedTarget));
    let checkpoint = stored.checkpoint;
    let processedEvents = 0;
    if (requestedTarget > checkpoint.simulatedTo) {
      const result = advanceRuntime(stored.state, stored.config, requestedTarget, {
        shouldYield: () => performance.now() - started >= runtimeBudget.milliseconds,
      });
      processedEvents = result.processedEvents;
      checkpoint = this.repository.commit(runtimeWorldId, checkpoint.commitId, stored.config, result.state,
        requestedTarget, trigger, realTime(Date.now()), processedEvents, Math.max(0, Math.round(performance.now() - started)));
      // All work and the commit above are synchronous. Reload only after they
      // succeed; no calculation is performed across an async SQL transaction.
    }
    const latest = this.repository.open(runtimeWorldId, realTime(Date.now()));
    if (checkpoint.simulatedTo < checkpoint.requestedTarget) await this.ensureAlarm();
    return this.present(latest, processedEvents);
  }

  private async ensureAlarm() {
    // A pending target is durable independently of the alarm registration.
    const scheduled = await this.ctx.storage.getAlarm();
    if (scheduled === null || scheduled <= Date.now()) await this.ctx.storage.setAlarm(Date.now() + 100);
  }

  async alarm() {
    const stored = this.repository.open(runtimeWorldId, realTime(Date.now()));
    if (stored.checkpoint.simulatedTo < stored.checkpoint.requestedTarget) {
      await this.advance(stored.checkpoint.requestedTarget, "recovery");
    }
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
