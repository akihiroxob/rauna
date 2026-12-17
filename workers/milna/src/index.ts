import { isPreviewDay, isSessionId, type ChatReply } from "./application/chat-session.js";
import { readTestimonyRequest } from "./application/chat-testimony.js";
import type { ConversationMessage } from "./application/understanding.js";
import { bodyLimit } from "hono/body-limit";
import { Hono } from "hono";
import { knownQuestion } from "./application/language.js";
import { requestsOlderMemory } from "./application/chat-context.js";
import { readRecent } from "./application/understanding.js";
import { chatPage, chatScript } from "./http/chat-page.js";
import { replyWithOllama, understandWithOllama } from "./infrastructure/ollama.js";
import { DEMO_END, DEMO_START } from "./application/world.js";
import { MilnaWorld } from "./infrastructure/milna-world.js";

export { MilnaWorld };

type Bindings = {
  WORLDS: DurableObjectNamespace<MilnaWorld>;
  LOCAL_DEMO?: string;
  DEMO_REAL_START_MS?: string;
  MILNA_OLLAMA_MODEL?: string;
};

const app = new Hono<{ Bindings: Bindings }>();

app.use("/demo/*", async (context, next) => {
  if (context.env.LOCAL_DEMO !== "1") return context.notFound();
  context.header("Cache-Control", "no-store");
  await next();
});

const worldId = "milna-demo";

function catchUp(env: Bindings, now: number) {
  const configured = env.DEMO_REAL_START_MS;
  if (!configured || !/^\d+$/.test(configured) || !Number.isSafeInteger(Number(configured))) return;
  const elapsed = Math.max(0, Math.floor((now - Number(configured)) / 1000));
  const target = Math.min(DEMO_START + elapsed, DEMO_END);
  return env.WORLDS.getByName(worldId).advanceDemo(worldId, target);
}

app.use("/demo/*", bodyLimit({ maxSize: 28 * 1024 }));

app.get("/demo/world", async (context) => {
  return context.json(await context.env.WORLDS.getByName(worldId).checkpoint(worldId));
});

app.post("/demo/advance", async (context) => {
  const body = await context.req.json<{ targetSeconds?: unknown }>().catch(() => null);
  const target = body?.targetSeconds;
  if (typeof target !== "number" || !Number.isSafeInteger(target) || target < 0 || target > DEMO_END) {
    return context.json({ code: "INVALID_DEMO_TIME" }, 400);
  }
  return context.json(await context.env.WORLDS.getByName(worldId).advanceDemo(worldId, target));
});

app.post("/demo/step", async (context) => {
  const body = await context.req.json<{ step?: unknown }>().catch(() => null);
  const step = body?.step;
  if (step !== "night" && step !== "morning") return context.json({ code: "INVALID_DEMO_STEP" }, 400);
  const result = await context.env.WORLDS.getByName(worldId).stepDemo(worldId, step);
  if (!result) return context.json({ code: "DEMO_END_REACHED" }, 409);
  return context.json(result);
});

app.post("/demo/catch-up", async (context) => {
  const result = catchUp(context.env, Date.now());
  if (!result) return context.json({ code: "DEMO_CLOCK_NOT_CONFIGURED" }, 409);
  return context.json(await result);
});

app.get("/demo/chat", context => {
  return context.html(chatPage(context.env.MILNA_OLLAMA_MODEL ? "ollama" : "scripted"));
});
app.get("/demo/chat.js", context => {
  context.header("Content-Type", "text/javascript; charset=utf-8");
  return context.body(chatScript);
});

app.get("/demo/chat/history", async (context) => {
  const conversationId = context.req.query("conversationId");
  const daysLater = Number(context.req.query("daysLater") ?? "0");
  if (!isSessionId(conversationId) || !isPreviewDay(daysLater)) {
    return context.json({ code: "INVALID_CHAT_SESSION" }, 400);
  }
  const world = context.env.WORLDS.getByName(worldId);
  return context.json({ turns: await world.chatHistory(conversationId, daysLater) });
});

app.post("/demo/ask", ask);
app.post("/demo/chat", ask);

type ChatResult = { reply: ChatReply } | { status: 409 | 503; code: string };
const testimonyRequiresSession: ChatReply = {
  text: "会話画面で「今日」を選ぶと、好きな花を覚えたり思い出したりできるよ。",
  usedFactIds: [],
  source: "record",
};

async function generateChat(
  world: DurableObjectStub<MilnaWorld>, model: string, question: string,
  daysLater: number, recent: ConversationMessage[],
): Promise<ChatResult> {
  const { simulatedTo, dates } = await world.chatReference(worldId, daysLater);
  let memoryRequest = null;
  if (requestsOlderMemory(question, recent)) {
    const understood = await understandWithOllama(model, question, recent, dates);
    if (!understood) return { status: 503, code: "OLLAMA_UNAVAILABLE" };
    memoryRequest = understood;
  }
  const data = await world.chatContext(worldId, question, daysLater, simulatedTo, memoryRequest, recent);
  if (!data) return { status: 409, code: "WORLD_ADVANCED_RETRY" };
  if (data.memorySearch === "empty") {
    return { reply: { text: "え、忘れちゃった！", usedFactIds: [], source: "record" } };
  }
  const reply = await replyWithOllama(model, data);
  if (reply) return { reply: { ...reply, source: "ollama" } };
  const intent = knownQuestion(question);
  if (daysLater === 0 && intent !== "other") {
    return { reply: { ...await world.answerDemo(worldId, intent), source: "fallback" } };
  }
  return { status: 503, code: "OLLAMA_UNAVAILABLE" };
}

async function ask(context: import("hono").Context<{ Bindings: Bindings }>) {
  const body = await context.req.json<{
    text?: unknown; daysLater?: unknown; recent?: unknown; conversationId?: unknown; requestId?: unknown;
  }>().catch(() => null);
  const question = body?.text;
  if (typeof question !== "string" || !question.trim() || question.length > 240) {
    return context.json({ code: "INVALID_DEMO_QUESTION" }, 400);
  }
  const { MILNA_OLLAMA_MODEL, WORLDS } = context.env;
  const world = WORLDS.getByName(worldId);
  if (context.req.path !== "/demo/chat" || !MILNA_OLLAMA_MODEL) {
    return context.json(await world.answerDemo(worldId, knownQuestion(question)));
  }

  const daysLater = body?.daysLater ?? 0;
  if (!isPreviewDay(daysLater)) return context.json({ code: "INVALID_RECALL_DAY" }, 400);

  const { conversationId, requestId } = body ?? {};
  const testimony = readTestimonyRequest(question);
  if (conversationId === undefined && requestId === undefined) {
    const recent = readRecent(body?.recent);
    if (!recent) return context.json({ code: "INVALID_RECENT_MESSAGES" }, 400);
    if (testimony) return context.json(testimonyRequiresSession);
    const result = await generateChat(world, MILNA_OLLAMA_MODEL, question, daysLater, recent);
    return "reply" in result ? context.json(result.reply) : context.json({ code: result.code }, result.status);
  }
  if (!isSessionId(conversationId) || !isSessionId(requestId)) {
    return context.json({ code: "INVALID_CHAT_SESSION" }, 400);
  }

  const claim = await world.claimChat(conversationId, requestId, daysLater, question);
  if (claim.kind === "saved") return context.json(claim.reply);
  if (claim.kind === "conflict") return context.json({ code: "CHAT_REQUEST_CONFLICT" }, 409);
  if (claim.kind === "busy") return context.json({ code: "CHAT_IN_PROGRESS" }, 409);
  let saved = false;
  try {
    if (testimony && daysLater === 0) {
      const reply = await world.completeChatTestimony(conversationId, requestId, claim.token, testimony);
      if (!reply) return context.json({ code: "CHAT_CLAIM_EXPIRED" }, 409);
      saved = true;
      return context.json(reply);
    }
    // Only the stored turns can become context for a persistent session.
    const result = testimony
      ? { reply: testimonyRequiresSession }
      : await generateChat(world, MILNA_OLLAMA_MODEL, question, daysLater, claim.recent);
    if (!("reply" in result)) return context.json({ code: result.code }, result.status);
    saved = await world.completeChat(conversationId, requestId, claim.token, result.reply);
    if (!saved) return context.json({ code: "CHAT_CLAIM_EXPIRED" }, 409);
    return context.json(result.reply);
  } finally {
    if (!saved) await world.releaseChat(conversationId, requestId, claim.token);
  }
}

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
