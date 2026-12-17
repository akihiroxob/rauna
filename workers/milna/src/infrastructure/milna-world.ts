import { DurableObject } from "cloudflare:workers";
import { answerDemoQuestion } from "../application/conversation.js";
import { DEMO_SEED, DEMO_START, openWorld } from "../application/world.js";
import { realTime, worldTime } from "../domain/time.js";
import { SqliteWorld } from "./sqlite-world.js";

const clock = () => realTime(Date.now());
const rules = { start: DEMO_START, secondsPerOperation: 120, appleEnergy: 0.25 };

export class MilnaWorld extends DurableObject {
  private readonly store = new SqliteWorld(this.ctx.storage);

  checkpoint(worldId: string) {
    return openWorld(this.store, worldId, { clock, seed: DEMO_SEED, startsAt: DEMO_START });
  }

  advanceDemo(worldId: string, targetSeconds: number) {
    return this.store.advance(this.checkpoint(worldId), worldTime(targetSeconds), clock(), rules);
  }

  answerDemo(worldId: string, text: string) {
    this.checkpoint(worldId);
    return answerDemoQuestion(text, this.store.completedBreakfast(), this.store.routineActivities());
  }
}
