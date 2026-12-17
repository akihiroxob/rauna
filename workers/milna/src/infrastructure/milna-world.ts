import type { QuestionIntent } from "../application/language.js";
import { DurableObject } from "cloudflare:workers";
import { answerDemoQuestion, answerMemoryQuestion } from "../application/conversation.js";
import { DEMO_SEED, DEMO_START, openWorld } from "../application/world.js";
import { realTime, worldTime } from "../domain/time.js";
import { SqliteWorld } from "./sqlite-world.js";

const clock = () => realTime(Date.now());
const rules = { start: DEMO_START, secondsPerOperation: 120, appleEnergy: 0.25, appleTasteReward: 0.85 };

export class MilnaWorld extends DurableObject {
  private readonly store = new SqliteWorld(this.ctx.storage);

  checkpoint(worldId: string) {
    return openWorld(this.store, worldId, { clock, seed: DEMO_SEED, startsAt: DEMO_START });
  }

  advanceDemo(worldId: string, targetSeconds: number) {
    return this.store.advance(this.checkpoint(worldId), worldTime(targetSeconds), clock(), rules);
  }

  answerDemo(worldId: string, intent: QuestionIntent) {
    this.checkpoint(worldId);
    return answerDemoQuestion(intent, this.store.completedBreakfast(), this.store.routineActivities());
  }

  recallDemo(worldId: string, atSeconds: number) {
    const checkpoint = this.checkpoint(worldId);
    // Only the lookup date advances in this preview. No days or memories are generated here.
    const at = worldTime(atSeconds);
    if (at < checkpoint.simulatedTo) return undefined;
    return answerMemoryQuestion(this.store.recallApple(at));
  }

}
