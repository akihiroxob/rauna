import { isPreviewDay, isSessionId, type ChatReply } from "./application/chat-session.js";
import { defaultTestimonyRetentionDays } from "./application/chat-testimony.js";
import type { ChatLanguage, LanguageFailure, MemoryInterpretation } from "./application/chat-language.js";
import type { ConversationMessage } from "./application/understanding.js";
import { bodyLimit } from "hono/body-limit";
import { Hono } from "hono";
import { knownQuestion } from "./application/language.js";
import { requestsOlderMemory } from "./application/chat-context.js";
import { readRecent } from "./application/understanding.js";
import { chatPage, chatScript, runtimeChatScript } from "./http/chat-page.js";
import { ollamaLanguage } from "./infrastructure/ollama.js";
import { DEMO_END, DEMO_START } from "./application/world.js";
import { previewBreakfastOperations, previewBreakfastSubjective, previewBreakfastWorld } from "./application/breakfast-world.js";
import { planningStart, previewPlanning } from "./application/planning-preview.js";
import { readConversationInput, validRequestAge } from "./application/runtime-conversation.js";
import { runtimeWorldId } from "./application/runtime-config.js";
import { worldTime } from "./domain/time.js";
import { MilnaWorld } from "./infrastructure/milna-world.js";
import { runtimeModelName, type RuntimeModelEnv } from "./infrastructure/runtime-model-config.js";
import { MilnaRuntime } from "./infrastructure/milna-runtime.js";

export { MilnaWorld, MilnaRuntime };

type Bindings = RuntimeModelEnv & {
  WORLDS: DurableObjectNamespace<MilnaWorld>;
  RUNTIME: DurableObjectNamespace<MilnaRuntime>;
  LOCAL_DEMO?: string;
  DEMO_REAL_START_MS?: string;
  RUNTIME_REAL_START_MS?: string;
  MILNA_OLLAMA_MODEL?: string;
  DEMO_TESTIMONY_RETENTION_DAYS?: string;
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

function runtimeTarget(env: Bindings, scheduled: number, received = Date.now()): number | undefined {
  const configured = env.RUNTIME_REAL_START_MS;
  if (!configured || !/^\d+$/.test(configured) || !Number.isSafeInteger(Number(configured))) return undefined;
  const elapsed = Math.max(0, Math.floor((Math.min(scheduled, received) - Number(configured)) / 1000));
  return DEMO_START + elapsed;
}

function catchUpRuntime(env: Bindings, scheduled: number, trigger: "batch" | "device_open") {
  const target = runtimeTarget(env, scheduled);
  if (target === undefined) return undefined;
  return env.RUNTIME.getByName(runtimeWorldId).advance(target, trigger);
}

app.use("/demo/*", bodyLimit({ maxSize: 28 * 1024 }));

app.get("/demo/world", async (context) => {
  return context.json(await context.env.WORLDS.getByName(worldId).checkpoint(worldId));
});

app.get("/demo/world/physics", context => {
  const requested = context.req.query("at");
  const target = requested === undefined ? DEMO_START : /^\d+$/.test(requested) ? Number(requested) : NaN;
  if (!Number.isSafeInteger(target) || target < DEMO_START || target > DEMO_END) {
    return context.json({ code: "INVALID_DEMO_TIME" }, 400);
  }
  const scenario = context.req.query("scenario");
  const view = context.req.query("view");
  if (view === "subjective" && (scenario === "breakfast" || scenario === "water" || scenario === undefined)) {
    return context.json(previewBreakfastSubjective(worldTime(target), scenario));
  }
  if (view !== undefined) return context.json({ code: "INVALID_DEMO_VIEW" }, 400);
  if (scenario === "breakfast" || scenario === "water") {
    return context.json(previewBreakfastOperations(worldTime(target), scenario));
  }
  if (scenario !== undefined) {
    return context.json({ code: "INVALID_DEMO_SCENARIO" }, 400);
  }
  return context.json(previewBreakfastWorld(worldTime(target)));
});

app.get("/demo/world/decision", context => {
  const scenario = context.req.query("scenario") ?? "breakfast";
  if (scenario !== "breakfast" && scenario !== "water" && scenario !== "rest" && scenario !== "school") {
    return context.json({ code: "INVALID_DEMO_SCENARIO" }, 400);
  }
  const start = planningStart(scenario);
  const requested = context.req.query("at");
  const target = requested === undefined ? start : /^\d+$/.test(requested) ? Number(requested) : NaN;
  if (!Number.isSafeInteger(target) || target < start || target > DEMO_END) {
    return context.json({ code: "INVALID_DEMO_TIME" }, 400);
  }
  return context.json(previewPlanning(scenario, worldTime(target)));
});

app.get("/demo/runtime", async context => {
  const result = catchUpRuntime(context.env, Date.now(), "device_open");
  return context.json(await (result ?? context.env.RUNTIME.getByName(runtimeWorldId).status()));
});

app.post("/demo/runtime/advance", async context => {
  const body = await context.req.json<{ targetSeconds?: unknown }>().catch(() => null);
  const target = body?.targetSeconds;
  if (typeof target !== "number" || !Number.isSafeInteger(target) || target < DEMO_START) {
    return context.json({ code: "INVALID_DEMO_TIME" }, 400);
  }
  return context.json(await context.env.RUNTIME.getByName(runtimeWorldId).advance(target, "device_open"));
});

app.post("/demo/runtime/catch-up", async context => {
  const result = catchUpRuntime(context.env, Date.now(), "device_open");
  if (!result) return context.json({ code: "RUNTIME_CLOCK_NOT_CONFIGURED" }, 409);
  return context.json(await result);
});

app.get("/demo/runtime/activities", async context => {
  const limit = Number(context.req.query("limit") ?? "100");
  const offset = Number(context.req.query("offset") ?? "0");
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 500 || !Number.isSafeInteger(offset) || offset < 0) {
    return context.json({ code: "INVALID_ACTIVITY_PAGE" }, 400);
  }
  return context.json(await context.env.RUNTIME.getByName(runtimeWorldId).activities(limit, offset));
});

app.get("/demo/runtime/memories", async context => {
  const tags = context.req.queries("tag") ?? [];
  const subject = context.req.query("subject");
  const type = context.req.query("type");
  const bounds = ["from", "to"].map(key => {
    const value = context.req.query(key);
    return value === undefined ? undefined : /^\d+$/.test(value) ? Number(value) : NaN;
  });
  const [from, to] = bounds;
  if (tags.length > 20 || tags.some(tag => !tag.trim() || tag.length > 128) || subject && subject.length > 128 ||
      type !== undefined && type !== "experience" && type !== "knowledge" && type !== "skill" ||
      bounds.some(value => value !== undefined && !Number.isSafeInteger(value)) ||
      from !== undefined && to !== undefined && from >= to) {
    return context.json({ code: "INVALID_MEMORY_QUERY" }, 400);
  }
  return context.json(await context.env.RUNTIME.getByName(runtimeWorldId).memories({
    tags, subject, type, from: from === undefined ? undefined : worldTime(from), to: to === undefined ? undefined : worldTime(to),
  }));
});

app.get("/demo/runtime/chat", context => context.html(chatPage("runtime", runtimeModelName(context.env))));
app.get("/demo/runtime/chat.js", context => {
  context.header("Content-Type", "text/javascript; charset=utf-8");
  return context.body(runtimeChatScript);
});
app.post("/demo/runtime/chat", async context => {
  const body = await context.req.json<{ targetSeconds?: unknown }>().catch(() => null);
  const input = readConversationInput(body);
  const manual = body?.targetSeconds;
  if (!input || manual !== undefined && (typeof manual !== "number" || !Number.isSafeInteger(manual) || manual < DEMO_START)) {
    return context.json({ code: "INVALID_CONVERSATION" }, 400);
  }
  const now = Date.now();
  const target = runtimeTarget(context.env, now) ?? (typeof manual === "number" ? manual : undefined);
  const result = await context.env.RUNTIME.getByName(runtimeWorldId).chat(input, target);
  if (!result) return context.json({ code: "CONVERSATION_NOT_FOUND" }, 404);
  if ("code" in result) return context.json(result, 409);
  return context.json(result, result.status === "completed" || result.status === "failed" ? 200 : 202);
});

app.get("/demo/runtime/chat/result", async context => {
  const deviceId = context.req.query("deviceId");
  const requestId = context.req.query("requestId");
  const input = readConversationInput({ deviceId, conversationId: deviceId, requestId, text: "status" });
  if (!input) return context.json({ code: "INVALID_CONVERSATION" }, 400);
  const result = await context.env.RUNTIME.getByName(runtimeWorldId).chatResult(input.deviceId, input.requestId);
  if (result) return context.json(result);
  return validRequestAge(input.requestId, Date.now()) ? context.json({ code: "CONVERSATION_NOT_FOUND" }, 404) : context.json({ code: "REQUEST_EXPIRED" }, 409);
});
app.get("/demo/runtime/chat/history", async context => {
  const deviceId = context.req.query("deviceId");
  const conversationId = context.req.query("conversationId");
  const uuid4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  if (!deviceId || !conversationId || !uuid4.test(deviceId) || !uuid4.test(conversationId)) return context.json({ code: "INVALID_CONVERSATION" }, 400);
  return context.json({ messages: await context.env.RUNTIME.getByName(runtimeWorldId).chatHistory(deviceId.toLowerCase(), conversationId.toLowerCase()) });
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

type ChatResult = { reply: ChatReply } | MemoryInterpretation | { status: 409 | 503; code: string };

const languageErrorCode: Record<LanguageFailure["failure"], string> = {
  unavailable: "OLLAMA_UNAVAILABLE",
  timeout: "CHAT_MODEL_TIMEOUT",
  "invalid-response": "INVALID_CHAT_MODEL_RESPONSE",
};

async function generateChat(
  world: DurableObjectStub<MilnaWorld>, language: ChatLanguage, question: string,
  daysLater: number, recent: ConversationMessage[], includeConversationMemory = false,
): Promise<ChatResult> {
  const { simulatedTo, dates } = await world.chatReference(worldId, daysLater);
  let memoryRequest = null;
  if (requestsOlderMemory(question, recent)) {
    const understood = await language.understand(question, recent, dates, includeConversationMemory);
    if ("failure" in understood) return { status: 503, code: languageErrorCode[understood.failure] };
    if ("memory" in understood) return understood;
    memoryRequest = understood.understanding;
  }
  const data = await world.chatContext(worldId, question, daysLater, simulatedTo, memoryRequest, recent);
  if (!data) return { status: 409, code: "WORLD_ADVANCED_RETRY" };
  if (data.memorySearch === "empty") {
    return { reply: { text: "え、忘れちゃった！", usedFactIds: [], source: "record" } };
  }
  const generated = await language.reply(data, includeConversationMemory);
  if (!("failure" in generated)) {
    if ("memory" in generated) return generated;
    return { reply: { ...generated.reply, source: "ollama" } };
  }
  const intent = knownQuestion(question);
  if (daysLater === 0 && intent !== "other") {
    return { reply: { ...await world.answerDemo(worldId, intent), source: "fallback" } };
  }
  return { status: 503, code: languageErrorCode[generated.failure] };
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
  const language = ollamaLanguage(MILNA_OLLAMA_MODEL);
  if (conversationId === undefined && requestId === undefined) {
    const recent = readRecent(body?.recent);
    if (!recent) return context.json({ code: "INVALID_RECENT_MESSAGES" }, 400);
    const result = await generateChat(world, language, question, daysLater, recent);
    if ("reply" in result) return context.json(result.reply);
    if ("status" in result) return context.json({ code: result.code }, result.status);
    return context.json({ code: "INVALID_CHAT_SESSION" }, 400);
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
    // Only the stored turns can become context for a persistent session.
    const result = await generateChat(world, language, question, daysLater, claim.recent, true);
    if ("status" in result) return context.json({ code: result.code }, result.status);
    if ("memory" in result) {
      const configured = Number(context.env.DEMO_TESTIMONY_RETENTION_DAYS);
      const retentionDays = Number.isSafeInteger(configured) && configured > 0 && configured <= 365
        ? configured : defaultTestimonyRetentionDays;
      const conversationReply = result.conversationReply && { ...result.conversationReply, source: "ollama" as const };
      const reply = await world.completeChatTestimony(worldId, conversationId, requestId, claim.token,
        result.memory, daysLater, retentionDays, conversationReply);
      if (!reply) return context.json({ code: "CHAT_CLAIM_EXPIRED" }, 409);
      saved = true;
      return context.json(reply);
    }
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
    if (env.LOCAL_DEMO === "1") {
      await Promise.all([catchUp(env, Math.min(event.scheduledTime, Date.now())), catchUpRuntime(env, event.scheduledTime, "batch")]);
    }
  },
};

export { MilnaDeviceService } from "./infrastructure/milna-device-service.js";
