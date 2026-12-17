import { DurableObject } from "cloudflare:workers";
import { DEMO_SEED, DEMO_START, openWorld } from "../application/world.js";
import { realTime } from "../domain/time.js";
import { SqliteWorld } from "./sqlite-world.js";

export class MilnaWorld extends DurableObject {
  private readonly store = new SqliteWorld(this.ctx.storage);

  checkpoint(worldId: string) {
    return openWorld(this.store, worldId, {
      clock: () => realTime(Date.now()),
      seed: DEMO_SEED,
      startsAt: DEMO_START,
    });
  }
}
