import { Hono } from "hono";
import { createMiddleware } from "hono/factory";
import { authenticateDevice, syncInbox, type InboxRepository } from "../application/inbox.js";
import { d1Inbox } from "../infrastructure/d1-inbox.js";
import { acceptWebhook } from "./line-webhook.js";

type WorkerEnv = {
  Bindings: {
    DB: D1Database;
    LINE_CHANNEL_SECRET?: string;
    LINE_DESTINATION?: string;
  };
  Variables: {
    inbox: InboxRepository;
    deviceId: string;
  };
};

function numberParameter(value: string | undefined, fallback: number) {
  if (value === undefined) return fallback;
  if (!/^\d+$/.test(value)) return NaN;
  return Number(value);
}

const app = new Hono<WorkerEnv>();
const requireDevice = createMiddleware<WorkerEnv>(async (context, next) => {
  context.header("Cache-Control", "no-store");
  const inbox = d1Inbox(context.env.DB);
  const deviceId = await authenticateDevice(inbox, context.req.header("Authorization"));
  if (!deviceId) return context.json({ code: "UNAUTHORIZED" }, 401);
  context.set("inbox", inbox);
  context.set("deviceId", deviceId);
  await next();
});

app.post("/webhooks/line", async (context) => {
  const inbox = d1Inbox(context.env.DB);
  const status = await acceptWebhook(
    context.req.raw,
    context.env.LINE_CHANNEL_SECRET,
    context.env.LINE_DESTINATION,
    inbox.saveIncoming,
  );
  return context.body(null, status);
});

app.get("/v1/contacts", requireDevice, async (context) => {
  const contacts = await context.var.inbox.contacts(context.var.deviceId);
  return context.json({ contacts });
});

app.get("/v1/sync", requireDevice, async (context) => {
  const after = numberParameter(context.req.query("after"), 0);
  const limit = numberParameter(context.req.query("limit"), 50);
  if (!Number.isSafeInteger(after) || !Number.isSafeInteger(limit) || limit < 1 || limit > 50) {
    return context.json({ code: "INVALID_CURSOR_OR_LIMIT" }, 400);
  }
  return context.json(await syncInbox(context.var.inbox, context.var.deviceId, after, limit));
});

app.notFound((context) => context.json({ code: "NOT_FOUND" }, 404));
app.onError((_error, context) => {
  context.header("Cache-Control", "no-store");
  return context.json({ code: "TEMPORARILY_UNAVAILABLE" }, 503);
});

export default app;
