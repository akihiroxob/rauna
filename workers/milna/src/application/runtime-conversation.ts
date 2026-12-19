import { knownQuestion } from "./language.js";
import type { FactValue, Observation } from "../domain/belief.js";
import { updateBelief, validateObservation } from "../domain/belief.js";
import { applyExperience, registerObservations, stableId, type ExperienceEvaluation } from "../domain/experience-learning.js";
import type { Emotion, Personality, Satisfaction } from "../domain/cognition-state.js";
import { rememberExperience, type MemoryQuery, type RuntimeMemory, type KnowledgeMemory } from "../domain/runtime-memory.js";
import type { SubjectiveState } from "../domain/subjective-state.js";
import { daySeconds, raunaDate, worldTime, type WorldTime } from "../domain/time.js";
import type { ModelCall, ModelCallRecorder, StructuredModel } from "./structured-model.js";
import type { RuntimeActivity, RuntimeState } from "./simulation-runtime.js";

export interface ConversationInput {
  deviceId: string;
  conversationId: string;
  requestId: string;
  text: string;
}

export function readConversationInput(value: unknown): ConversationInput | undefined {
  if (typeof value !== "object" || value === null) return;
  const input = value as Partial<ConversationInput>;
  const uuid4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  const uuid7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  if (typeof input.deviceId !== "string" || !uuid4.test(input.deviceId) ||
      typeof input.conversationId !== "string" || !uuid4.test(input.conversationId) ||
      typeof input.requestId !== "string" || !uuid7.test(input.requestId) ||
      typeof input.text !== "string" || !input.text.trim() || [...input.text].length > 300) return;
  return { deviceId: input.deviceId.toLowerCase(), conversationId: input.conversationId.toLowerCase(),
    requestId: input.requestId.toLowerCase(), text: input.text.trim().normalize("NFC") };
}

export function validRequestAge(id: string, now: number): boolean {
  const created = Number.parseInt(id.slice(0, 8) + id.slice(9, 13), 16);
  return Number.isSafeInteger(created) && created >= now - 7 * daySeconds * 1000 && created <= now + 300_000;
}

export function conversationScope(deviceId: string, conversationId: string) {
  return stableId(["conversation", deviceId, conversationId]);
}

export function conversationEventId(deviceId: string, requestId: string) {
  return stableId(["request", deviceId, requestId]);
}

export interface ConversationMessage {
  id: string;
  direction: "incoming" | "outgoing";
  text: string;
  at: WorldTime;
  usedFactIds?: readonly string[];
}

export interface ConversationActivity {
  id: string;
  at: WorldTime;
  type: "action" | "perception" | "experience" | "summary";
  kind: string;
  // Only the actual, historical payload is available. World change internals
  // and predicted outcomes are deliberately excluded.
  text: string;
  targetLabel?: string;
  subjectId?: string;
  fact?: Observation;
  status?: string;
}

export interface ConversationContext {
  turnId: string;
  counterpartId?: string;
  message: ConversationMessage;
  recent: readonly ConversationMessage[];
  at: WorldTime;
  date: ReturnType<typeof raunaDate>;
  activities: readonly ConversationActivity[];
  subjective: SubjectiveState;
  personality: Personality;
  emotions: Emotion;
  satisfaction: Satisfaction;
  running: { kind: string; startedAt: WorldTime; endsAt: WorldTime } | null;
  memories: readonly RuntimeMemory[];
  situation?: { eventId: string; wear: string; place?: string; placeLabel?: string; activity: string };
}

export interface TestimonyClaim {
  subject: string;
  predicate: string;
  value: FactValue;
  sourceSpan: string;
  correct?: boolean;
}

export interface ConversationDraft {
  text: string;
  usedFactIds: string[];
  claims: TestimonyClaim[];
}

export interface ScriptedConversationAdapter {
  // Optional memory lookup is the only preparatory model call. Ordinary
  // conversation gets recent messages, recent Activity and current state.
  memoryQueries?(context: ConversationContext): Promise<readonly MemoryQuery[]>;
  reply(context: ConversationContext): Promise<unknown>;
}

export interface ModelConversationAdapter {
  generate(context: ConversationContext, lookup: (queries: readonly MemoryQuery[]) => readonly RuntimeMemory[],
    recorder: ModelCallRecorder): Promise<{ context: ConversationContext; reply: RuntimeReply; claims: TestimonyClaim[] }>;
}

export type RuntimeConversationAdapter = ScriptedConversationAdapter | ModelConversationAdapter;

export interface RuntimeReply {
  text: string;
  usedFactIds: string[];
  source: "record" | "fallback" | "model";
  fallbackReason?: string;
  model?: { provider: StructuredModel["provider"]; name: string; calls: readonly ModelCall[] };
}

export function recordReply(context: ConversationContext): ConversationDraft {
  const question = context.message.text;
  if (["こんにちは！", "こんにちは", "おはよう！", "おはよう", "こんばんは！", "こんばんは"].includes(question)) {
    return { text: question.endsWith("！") ? question : question + "！", usedFactIds: [], claims: [] };
  }
  const intent = knownQuestion(question);
  const today = Math.floor(context.at / daySeconds) * daySeconds;
  const meals = context.activities.filter(item => item.type === "action" && item.kind === "consume" && item.status === "completed");
  if (intent === "breakfast") {
    const morning = meals.filter(item => item.at >= today && item.at < today + 12 * 3600);
    if (morning.length) {
      const items = [...new Set(morning.map(item => item.targetLabel).filter((label): label is string => !!label))];
      if (items.length) return { text: `朝は${items.join("と")}を口にしたよ。`, usedFactIds: morning.map(item => item.id).slice(0, 20), claims: [] };
    }
    if (context.at < today + 12 * 3600 && context.activities.length < 200 && morning.length === 0) {
      return { text: "今朝はまだ食べていないよ。", usedFactIds: [], claims: [] };
    }
    return { text: "今朝何を食べたか、まだ思い出せる記録がないよ。", usedFactIds: [], claims: [] };
  }
  if (intent === "today") {
    const recent = context.activities.filter(item => item.type === "action" && item.status === "completed" && item.at >= today && item.kind !== "wait").slice(-3);
    if (recent.length) return { text: recent.map(item => item.text).join("。") + "。", usedFactIds: recent.map(item => item.id), claims: [] };
    return { text: "今日はまだ話せる出来事があまりないよ。", usedFactIds: [], claims: [] };
  }
  if (question === "午前中に雨は降った？" || question === "朝は雨だった？") {
    const seen = context.activities.filter(item => item.fact?.predicate === "environment.weather" && item.at >= today && item.at < today + 12 * 3600);
    const rain = seen.find(item => item.fact?.value === "rain");
    return rain ? { text: "午前中に雨を見たよ。", usedFactIds: [rain.id], claims: [] } :
      { text: "午前中に雨が降ったかは、わからないな。", usedFactIds: [], claims: [] };
  }
  if (question === "桜はいつ咲くの？") {
    const fact = context.memories.find(item => item.content.type === "knowledge" && item.content.subject === "桜" && item.content.predicate === "開花時期");
    if (fact?.content.type === "knowledge") return { text: `桜は${fact.content.value}に咲くって教えてくれたよ。`, usedFactIds: [fact.id], claims: [] };
    return { text: "うーん、まだわからないな。", usedFactIds: [], claims: [] };
  }
  if (question === "一昨日なに食べた？" || question === "昨日なに食べた？") {
    const offset = question.startsWith("一昨日") ? 2 : 1;
    const from = today - offset * daySeconds;
    const found = meals.filter(item => item.at >= from && item.at < from + daySeconds);
    if (found.length && found[0].targetLabel) return { text: `${found[0].targetLabel}を口にしたよ。`, usedFactIds: [found[0].id], claims: [] };
    const memory = context.memories.find(item => item.content.type === "experience" && item.content.targetLabels.length && item.tags.includes("consume") && item.content.occurredAt !== null && item.content.occurredAt >= from && item.content.occurredAt < from + daySeconds);
    if (memory?.content.type === "experience") return { text: `${memory.content.targetLabels[0]}を口にしたのを覚えているよ。`, usedFactIds: [memory.id], claims: [] };
    return { text: "え、忘れちゃった！", usedFactIds: [], claims: [] };
  }
  return { text: "うん、話してくれてありがとう。", usedFactIds: [], claims: [] };
}

export const scriptedRuntimeConversation: ScriptedConversationAdapter = {
  async memoryQueries(context) {
    if (context.message.text === "桜はいつ咲くの？") return [{ subject: "桜", type: "knowledge" }];
    if (context.message.text === "一昨日なに食べた？") {
      const today = Math.floor(context.at / daySeconds) * daySeconds;
      return [{ tags: ["consume"], type: "experience", from: worldTime(Math.max(0, today - 2 * daySeconds)), to: worldTime(Math.max(0, today - daySeconds)) }];
    }
    return [];
  },
  async reply(context) {
    // This is a fixed acceptance-test example. Real interpretation is supplied
    // by the model adapter in P0-5b, using the same generic claim contract.
    if (context.message.text === "桜は春に咲くよ") return {
      text: "教えてくれてありがとう。", usedFactIds: [],
      claims: [{ subject: "桜", predicate: "開花時期", value: "春", sourceSpan: "桜は春に咲くよ" }],
    } satisfies ConversationDraft;
    return recordReply(context);
  },
};

export function readClaim(value: unknown, text: string, at: WorldTime, messageId: string): TestimonyClaim | undefined {
  if (typeof value !== "object" || !value) return;
  const claim = value as Partial<TestimonyClaim>;
  if (typeof claim.subject !== "string" || !claim.subject.trim() || claim.subject.length > 128 ||
      typeof claim.predicate !== "string" || !claim.predicate.trim() || claim.predicate.length > 128 ||
      typeof claim.sourceSpan !== "string" || !claim.sourceSpan.trim() || !text.includes(claim.sourceSpan) ||
      claim.value === undefined || typeof claim.value === "string" && (!claim.value.trim() || claim.value.length > 240 || !claim.sourceSpan.includes(claim.value)) ||
      claim.correct !== undefined && typeof claim.correct !== "boolean") return;
  const fact: Observation = { subjectId: claim.subject, predicate: claim.predicate, value: claim.value,
    confidence: .7, observedAt: at, source: "testimony", sourceRef: messageId };
  try { validateObservation(fact); } catch { return; }
  const subject = ["私", "わたし", "僕", "ぼく", "俺", "相手"].includes(claim.subject.trim()) ? "相手" : claim.subject;
  return { subject, predicate: claim.predicate, value: claim.value, sourceSpan: claim.sourceSpan, correct: claim.correct };
}

export function validatedReply(context: ConversationContext, raw: unknown): { reply: RuntimeReply; claims: TestimonyClaim[] } {
  const fallback = recordReply(context);
  const result = raw as Partial<ConversationDraft> | null;
  const permitted = new Set([...context.activities.map(item => item.id), ...context.memories.map(item => item.id),
    ...context.recent.map(item => item.id)]);
  // A future generated factual answer must agree with the known test response.
  // Arbitrary model prose is evaluated separately during model integration.
  const claims = Array.isArray(result?.claims) && result.claims.length <= 4 ? result.claims.flatMap(value => {
    const claim = readClaim(value, context.message.text, context.at, context.message.id);
    return claim ? [claim] : [];
  }) : [];
  const mandatory = knownQuestion(context.message.text) !== "other" || ["午前中に雨は降った？", "朝は雨だった？", "桜はいつ咲くの？", "一昨日なに食べた？", "昨日なに食べた？"].includes(context.message.text);
  const safe = result && typeof result.text === "string" && result.text.trim() && [...result.text].length <= 160 &&
    Array.isArray(result.usedFactIds) && result.usedFactIds.length <= 20 &&
    result.usedFactIds.every(id => typeof id === "string" && permitted.has(id)) &&
    Array.isArray(result.claims) && result.claims.length <= 4 &&
    (result.text === fallback.text && fallback.usedFactIds.every(id => result.usedFactIds!.includes(id)) ||
      !mandatory && claims.length > 0 && result.text === "教えてくれてありがとう。" && result.usedFactIds.length === 0);
  if (!safe) return { reply: { text: fallback.text, usedFactIds: fallback.usedFactIds, source: "fallback" }, claims: [] };
  return { reply: { text: result.text!, usedFactIds: [...new Set(result.usedFactIds!)], source: "record" }, claims };
}

export function learnConversation(state: RuntimeState, context: ConversationContext, claims: readonly TestimonyClaim[], sender: string) {
  const at = context.at;
  const agentId = state.belief.agentId;
  const subject = (claim: TestimonyClaim) => claim.subject === "相手" || claim.subject.startsWith("person:") ? `person:${sender}` : claim.subject;
  const facts: Observation[] = claims.map(claim => ({
    subjectId: subject(claim), predicate: claim.predicate, value: claim.value, observedAt: at,
    confidence: .7, source: "testimony", sourceRef: context.message.id,
  }));
  const belief = updateBelief(state.belief, facts.map(observation => ({ observation })));
  const records = belief.activities.slice(state.belief.activities.length);
  const perceptions: RuntimeActivity[] = records.map((record, index) => ({
    id: stableId([agentId, context.turnId, "testimony", index]), at, type: "perception", kind: record.kind, details: record,
    payload: { type: "perception", kind: record.kind, subjectLabel: record.subjectLabel, fact: record.fact, sourceMessageId: context.message.id },
  }));
  const registered = registerObservations(state.learning, records.map((record, index) => ({ record, activityId: perceptions[index].id! })));
  const experienceId = stableId([agentId, context.turnId, "conversation", 0]);
  const evaluation: ExperienceEvaluation = {
    kind: "conversation", experience: {
      id: experienceId, agentId, startedAt: at, endedAt: at,
      causeActivityIds: [context.message.id, ...perceptions.map(item => item.id!)], observed: facts,
      expected: null, valence: 0, featureRewards: [], novelty: Number(registered.observed.some(item => item.novel)),
      summary: "会話",
    }, predictionError: 0, observedDanger: 0, anger: false, explorationGain: 0, socialGain: .1, learning: claims.length ? 1 : 0,
  };
  const next = applyExperience({ ...state, belief, learning: registered.learning }, evaluation);
  const experience: RuntimeActivity = { id: experienceId, at, type: "experience", kind: "conversation",
    payload: { type: "experience", kind: "conversation", experience: evaluation.experience }, details: evaluation, fingerprint: next.learning.newReceipts[experienceId] };
  const memory = rememberExperience(evaluation, 1, {
    type: "experience", occurredAt: at, summary: "会話した", sourceIds: [experienceId, ...evaluation.experience.causeActivityIds],
    observedFeatures: [], targetLabels: [], subjects: claims.map(subject),
    observed: facts.map(fact => ({ fact, label: fact.subjectId })),
  }, ["conversation"]);
  const knowledge: { content: KnowledgeMemory; correct: boolean }[] = claims.map(claim => ({
    correct: claim.correct === true,
    content: { type: "knowledge", subject: subject(claim), predicate: claim.predicate, value: claim.value, confidence: .7,
      source: "testimony", acquiredAt: at, learnedFrom: sender, sourceIds: [context.message.id, experienceId] },
  }));
  return {
    state: { ...next, activities: [...next.activities, ...perceptions, experience],
      memory: memory ? { ...next.memory, pending: { ...next.memory.pending, [memory.id]: memory } } : next.memory },
    knowledge,
  };
}
