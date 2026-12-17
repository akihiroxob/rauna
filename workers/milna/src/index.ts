import { bodyLimit } from "hono/body-limit";
import { Hono } from "hono";
import { MilnaWorld } from "./infrastructure/milna-world.js";

export { MilnaWorld };

type Bindings = {
  WORLDS: DurableObjectNamespace<MilnaWorld>;
  LOCAL_DEMO?: string;
};

const app = new Hono<{ Bindings: Bindings }>();

app.use("/demo/*", async (context, next) => {
  if (context.env.LOCAL_DEMO !== "1") return context.notFound();
  context.header("Cache-Control", "no-store");
  await next();
});

const worldId = "milna-demo";

app.use("/demo/*", bodyLimit({ maxSize: 2048 }));

app.get("/demo/world", async (context) => {
  return context.json(await context.env.WORLDS.getByName(worldId).checkpoint(worldId));
});

app.post("/demo/advance", async (context) => {
  const body = await context.req.json<{ targetSeconds?: unknown }>().catch(() => null);
  const target = body?.targetSeconds;
  if (typeof target !== "number" || !Number.isSafeInteger(target) || target < 0 || target >= 86400) {
    return context.json({ code: "INVALID_DEMO_TIME" }, 400);
  }
  return context.json(await context.env.WORLDS.getByName(worldId).advanceDemo(worldId, target));
});

app.post("/demo/ask", async (context) => {
  const body = await context.req.json<{ text?: unknown }>().catch(() => null);
  const question = body?.text;
  if (typeof question !== "string" || !question.trim() || question.length > 240) {
    return context.json({ code: "INVALID_DEMO_QUESTION" }, 400);
  }
  return context.json(await context.env.WORLDS.getByName(worldId).answerDemo(worldId, question));
});

export default app;
