import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { createMiddleware } from "hono/factory";
import { authenticateDevice, syncInbox, type InboxRepository } from "../application/inbox.js";
import { sendMessage } from "../application/send-message.js";
import { d1Inbox } from "../infrastructure/d1-inbox.js";
import { d1Outbox } from "../infrastructure/d1-outbox.js";
import { linePush } from "../infrastructure/line-push.js";
import { acceptWebhook } from "./line-webhook.js";

type WorkerEnv = {
  Bindings: {
    DB: D1Database;
    LINE_CHANNEL_SECRET?: string;
    LINE_DESTINATION?: string;
    LINE_CHANNEL_ACCESS_TOKEN?: string;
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
  const includeSent = context.req.query("include_sent") === "1";
  return context.json(await syncInbox(context.var.inbox, context.var.deviceId, after, limit, includeSent));
});

const limitOutgoingBody = bodyLimit({
  maxSize: 2048,
  onError: (context) => context.json({ code: "MESSAGE_TOO_LARGE" }, 413),
});

app.post("/v1/messages", requireDevice, limitOutgoingBody, async (context) => {
  const request: unknown = await context.req.json().catch(() => null);
  if (typeof request !== "object" || request === null) {
    return context.json({ code: "INVALID_MESSAGE" }, 400);
  }
  const { retry_key, conversation_id, text } = request as Record<string, unknown>;
  if (typeof retry_key !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(retry_key)
      || typeof conversation_id !== "string" || !conversation_id || conversation_id.length > 128
      || typeof text !== "string" || !text.trim() || [...text].length > 60) {
    return context.json({ code: "INVALID_MESSAGE" }, 400);
  }
  const token = context.env.LINE_CHANNEL_ACCESS_TOKEN;
  if (!token) return context.json({ code: "SEND_UNAVAILABLE" }, 503);
  const status = await sendMessage(d1Outbox(context.env.DB), linePush(token), context.var.deviceId, {
    retryKey: retry_key, contactId: conversation_id, text,
  });
  return context.body(null, status);
});

app.notFound((context) => context.json({ code: "NOT_FOUND" }, 404));
app.onError((_error, context) => {
  context.header("Cache-Control", "no-store");
  return context.json({ code: "TEMPORARILY_UNAVAILABLE" }, 503);
});

export default app;
