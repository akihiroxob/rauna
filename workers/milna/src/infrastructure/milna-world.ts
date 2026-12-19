import type { ChatReply } from "../application/chat-session.js";
import type { ConversationMemoryIntent } from "../application/chat-testimony.js";
import { SqliteChat } from "./sqlite-chat.js";
import type { ConversationMessage, Understanding } from "../application/understanding.js";
import { buildChatContext, chatDates } from "../application/chat-context.js";
import type { QuestionIntent } from "../application/language.js";
import { DurableObject } from "cloudflare:workers";
import { answerDemoQuestion, answerMemoryQuestion } from "../application/conversation.js";
import { DEMO_END, DEMO_START, openWorld } from "../application/world.js";
import { breakfastSeed } from "../config/breakfast-seed.js";
import { daySeconds, realTime, worldTime } from "../domain/time.js";
import { SqliteWorld } from "./sqlite-world.js";

const clock = () => realTime(Date.now());
const rules = {
  start: DEMO_START,
  secondsPerOperation: 120,
  appleEnergy: breakfastSeed.world.apple.nutrition.energyGain,
  appleTasteReward: 0.85,
};

export class MilnaWorld extends DurableObject {
  private readonly store = new SqliteWorld(this.ctx.storage);
  private readonly chat = new SqliteChat(this.ctx.storage);

  chatHistory(conversationId: string, daysLater: number) {
    return this.chat.history(conversationId, daysLater);
  }

  claimChat(conversationId: string, requestId: string, daysLater: number, question: string) {
    return this.chat.claim(conversationId, requestId, daysLater, question, clock());
  }

  completeChat(conversationId: string, requestId: string, token: string, reply: ChatReply) {
    return this.chat.complete(conversationId, requestId, token, reply, clock());
  }

  completeChatTestimony(
    worldId: string, conversationId: string, requestId: string, token: string,
    request: ConversationMemoryIntent, daysLater: number, retentionDays: number, conversationReply?: ChatReply,
  ) {
    const at = this.checkpoint(worldId).simulatedTo;
    return this.chat.completeTestimony(conversationId, requestId, token, request, clock(), at, daysLater,
      retentionDays, conversationReply);
  }

  releaseChat(conversationId: string, requestId: string, token: string) {
    this.chat.release(conversationId, requestId, token);
  }

  checkpoint(worldId: string) {
    return openWorld(this.store, worldId, clock);
  }

  advanceDemo(worldId: string, targetSeconds: number) {
    return this.store.advance(this.checkpoint(worldId), worldTime(targetSeconds), clock(), rules);
  }

  stepDemo(worldId: string, step: "night" | "morning") {
    const checkpoint = this.checkpoint(worldId);
    const dayStart = Math.floor(checkpoint.simulatedTo / daySeconds) * daySeconds;
    const target = step === "night" ? dayStart + daySeconds - 1 : dayStart + daySeconds + DEMO_START;
    if (target > DEMO_END) return undefined;
    return this.store.advance(checkpoint, worldTime(target), clock(), rules);
  }

  answerDemo(worldId: string, intent: QuestionIntent) {
    const { simulatedTo } = this.checkpoint(worldId);
    const dayStart = Math.floor(simulatedTo / daySeconds) * daySeconds;
    return answerDemoQuestion(
      intent,
      this.store.completedBreakfast(dayStart, simulatedTo),
      this.store.routineActivities(dayStart, simulatedTo),
    );
  }

  chatReference(worldId: string, daysLater: number) {
    const { simulatedTo } = this.checkpoint(worldId);
    return { simulatedTo, dates: chatDates(worldTime(simulatedTo + daysLater * daySeconds)) };
  }

  chatContext(
    worldId: string, question: string, daysLater: number, expectedTime: number,
    understanding: Understanding | null, recent: ConversationMessage[],
  ) {
    const checkpoint = this.checkpoint(worldId);
    if (checkpoint.simulatedTo !== expectedTime) return undefined;
    const { state, routine, sweetPreference } = this.store.advance(checkpoint, checkpoint.simulatedTo, clock(), rules);
    const at = worldTime(checkpoint.simulatedTo + daysLater * daySeconds);
    return buildChatContext(question, recent, understanding, at, daysLater > 0 ? null : {
      occupied: routine.occupied,
      ...(routine.occupied === "home" ? { room: state.location } : {}),
      energy: state.energy,
      fatigue: routine.fatigue,
      sweetPreference: sweetPreference.score,
    }, {
      activities: (from, through, limit) => this.store.chatActivities(from, through, limit),
      memories: (time, from, through, tags, limit) =>
        this.store.recallMemories(time, from, through, tags, limit).map(memory => ({
          id: memory.activityId ?? memory.id, at: memory.occurredAt, source: "memory",
          kind: memory.activityId === null ? "experience" : "consume", text: memory.text,
        })),
    });
  }

  recallDemo(worldId: string, atSeconds: number) {
    const checkpoint = this.checkpoint(worldId);
    // Only the lookup date advances in this preview. No days or memories are generated here.
    const at = worldTime(atSeconds);
    if (at < checkpoint.simulatedTo) return undefined;
    return answerMemoryQuestion(this.store.recallApple(at));
  }

}
