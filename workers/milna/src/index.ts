import { bodyLimit } from "hono/body-limit";
import { Hono } from "hono";
import { DEMO_START } from "./application/world.js";
import { MilnaWorld } from "./infrastructure/milna-world.js";

export { MilnaWorld };

type Bindings = {
  WORLDS: DurableObjectNamespace<MilnaWorld>;
  LOCAL_DEMO?: string;
  DEMO_REAL_START_MS?: string;
};

const app = new Hono<{ Bindings: Bindings }>();

app.use("/demo/*", async (context, next) => {
  if (context.env.LOCAL_DEMO !== "1") return context.notFound();
  context.header("Cache-Control", "no-store");
  await next();
});

const worldId = "milna-demo";
const dayEnd = 86_399;

function catchUp(env: Bindings, now: number) {
  const configured = env.DEMO_REAL_START_MS;
  if (!configured || !/^\d+$/.test(configured) || !Number.isSafeInteger(Number(configured))) return;
  const elapsed = Math.max(0, Math.floor((now - Number(configured)) / 1000));
  const target = Math.min(DEMO_START + elapsed, dayEnd);
  return env.WORLDS.getByName(worldId).advanceDemo(worldId, target);
}

app.use("/demo/*", bodyLimit({ maxSize: 2048 }));

app.get("/demo/world", async (context) => {
  return context.json(await context.env.WORLDS.getByName(worldId).checkpoint(worldId));
});

app.post("/demo/advance", async (context) => {
  const body = await context.req.json<{ targetSeconds?: unknown }>().catch(() => null);
  const target = body?.targetSeconds;
  if (typeof target !== "number" || !Number.isSafeInteger(target) || target < 0 || target > dayEnd) {
    return context.json({ code: "INVALID_DEMO_TIME" }, 400);
  }
  return context.json(await context.env.WORLDS.getByName(worldId).advanceDemo(worldId, target));
});

app.post("/demo/catch-up", async (context) => {
  const result = catchUp(context.env, Date.now());
  if (!result) return context.json({ code: "DEMO_CLOCK_NOT_CONFIGURED" }, 409);
  return context.json(await result);
});

app.post("/demo/ask", async (context) => {
  const body = await context.req.json<{ text?: unknown }>().catch(() => null);
  const question = body?.text;
  if (typeof question !== "string" || !question.trim() || question.length > 240) {
    return context.json({ code: "INVALID_DEMO_QUESTION" }, 400);
  }
  return context.json(await context.env.WORLDS.getByName(worldId).answerDemo(worldId, question));
});

app.post("/demo/recall", async (context) => {
  const body = await context.req.json<{ atSeconds?: unknown }>().catch(() => null);
  const at = body?.atSeconds;
  if (typeof at !== "number" || !Number.isSafeInteger(at) || at < 0) {
    return context.json({ code: "INVALID_RECALL_TIME" }, 400);
  }
  const result = await context.env.WORLDS.getByName(worldId).recallDemo(worldId, at);
  if (!result) return context.json({ code: "RECALL_BEFORE_CHECKPOINT" }, 409);
  return context.json(result);
});

export default {
  fetch: app.fetch,
  async scheduled(event: ScheduledController, env: Bindings) {
    if (env.LOCAL_DEMO === "1") await catchUp(env, event.scheduledTime);
  },
};
