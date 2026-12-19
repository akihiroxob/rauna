import { advanceRuntime, resumeConversationBoundary, runtimeBudget } from "../application/simulation-runtime.js";
import { scriptedRuntimeConversation, validatedReply, type RuntimeConversationAdapter, type RuntimeReply, type TestimonyClaim } from "../application/runtime-conversation.js";
import { realTime, type WorldTime } from "../domain/time.js";
import { ConversationConflict } from "./runtime-conversation-storage.js";
import type { RuntimeTrigger, SqliteRuntime } from "./sqlite-runtime.js";

async function withDeadline<T>(work: () => Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([work(), new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("Conversation deadline exceeded")), 50_000);
    })]);
  } finally { if (timer !== undefined) clearTimeout(timer); }
}

export async function driveRuntime(repository: SqliteRuntime, worldId: string, target: WorldTime, trigger: RuntimeTrigger,
  adapter: RuntimeConversationAdapter = scriptedRuntimeConversation, beforeReply?: (expiresAt: number) => Promise<void>) {
  const started = performance.now();
  const now = () => realTime(Date.now());
  const initial = repository.open(worldId, now());
  if (target > initial.checkpoint.requestedTarget) repository.requestTarget(worldId, target);
  let processedEvents = 0;
  // Bound the number of synchronous transitions too. Any unfinished work can
  // resume from SQLite after an Alarm or the next access.
  for (let transitions = 0; transitions < 6; transitions++) {
    const stored = repository.open(worldId, now());
    const { checkpoint, config, state } = stored;
    const pending = repository.nextConversation(worldId);
    if (checkpoint.phase === "conversation_barrier") {
      if (!pending || pending.at > checkpoint.simulatedTo) {
        const resumed = resumeConversationBoundary(state, config);
        repository.commit(worldId, checkpoint.commitId, config, resumed, checkpoint.requestedTarget, "conversation", now(), 0, 0);
        continue;
      }
      const lease = repository.claimConversation(worldId, now());
      if (!lease) break; // Another invocation owns the still-valid lease.
      try {
        // Register crash recovery before crossing the external await. A lost
        // invocation must not leave a durable processing lease unscheduled.
        await beforeReply?.(lease.expiresAt);
        let context = repository.conversationContext(worldId, lease, now());
        let final: { reply: RuntimeReply; claims: TestimonyClaim[] } | undefined;
        if (!lease.exhausted) {
          try {
            final = await withDeadline(async () => {
              const lookup = (queries: Parameters<SqliteRuntime["conversationMemories"]>[2]) =>
                repository.conversationMemories(worldId, lease, queries, now());
              if ("generate" in adapter) {
                const generated = await adapter.generate(context, lookup, {
                  start: call => repository.recordModelCall(worldId, lease, call, now()),
                  finish: (index, call) => { repository.recordModelCall(worldId, lease, call, now(), index); },
                });
                context = generated.context;
                return generated;
              }
              const queries = await adapter.memoryQueries?.(context) ?? [];
              context = { ...context, memories: lookup(queries) };
              return validatedReply(context, await adapter.reply(context));
            });
          } catch (error) {
            if (error instanceof ConversationConflict) throw error;
            if (lease.event.attempt < 2) {
              repository.releaseConversation(worldId, lease, now());
              continue;
            }
            // The second attempt failed. Fall back to the frozen record.
          }
        }
        const { reply, claims } = final ?? validatedReply(context, undefined);
        const calls = repository.modelCalls(worldId, lease, now());
        if (calls.length) {
          const last = calls.at(-1)!;
          reply.model = { provider: last.provider, name: last.model, calls };
          if (!final) reply.fallbackReason = "model_unavailable";
        }
        repository.completeConversation(worldId, lease, context, reply, claims, now());
      } catch (error) {
        if (!(error instanceof ConversationConflict && error.code === "STALE_CONVERSATION_LEASE")) throw error;
        // Another invocation recovered a timed-out lease. Its result wins.
        break;
      }
      continue;
    }
    if (checkpoint.simulatedTo >= checkpoint.requestedTarget && !pending) break;
    const conversationAt = pending && pending.at <= checkpoint.requestedTarget ? pending.at : undefined;
    if (checkpoint.simulatedTo >= checkpoint.requestedTarget && conversationAt === undefined) break;
    const result = advanceRuntime(state, config, checkpoint.requestedTarget, {
      conversationAt, maxEvents: Math.max(0, runtimeBudget.events - processedEvents),
      shouldYield: () => performance.now() - started >= runtimeBudget.milliseconds,
    });
    if (!result.state.conversationBoundary && result.state.execution.at === checkpoint.simulatedTo) break;
    processedEvents += result.processedEvents;
    repository.commit(worldId, checkpoint.commitId, config, result.state, checkpoint.requestedTarget,
      result.state.conversationBoundary ? "conversation" : trigger, now(), result.processedEvents, Math.max(0, Math.round(performance.now() - started)));
    if (!result.state.conversationBoundary) break;
  }
  return { stored: repository.open(worldId, now()), processedEvents };
}
