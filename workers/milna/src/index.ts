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

app.get("/demo/world", async (context) => {
  const worldId = "milna-demo";
  return context.json(await context.env.WORLDS.getByName(worldId).checkpoint(worldId));
});

export default app;
