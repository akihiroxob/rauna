import { daySeconds, raunaDate, type WorldTime } from "../domain/time.js";
import type { ConversationMessage, Understanding } from "./understanding.js";

const factLimit = 8;
const memoryLimit = 5;

export type ChatActivity = "consume" | "school" | "rest" | "sleep";

export interface ChatFact {
  id: number;
  source: "activity" | "memory";
  kind: ChatActivity;
  at: WorldTime;
  text: string;
  tasteReward?: number;
}

export interface ChatStatus {
  occupied: "home" | "school" | "rest" | "sleep";
  room?: "bedroom" | "kitchen";
  energy: number;
  fatigue: number;
  sweetPreference: number;
}

export interface ChatRecords {
  activities(from: number, through: number, kind: ChatActivity | undefined, limit: number): ChatFact[];
  mealMemories(at: WorldTime, from: number, through: number, limit: number): ChatFact[];
}

export interface ChatContext {
  question: string;
  recent: ConversationMessage[];
  now: { date: ReturnType<typeof raunaDate>; time: string };
  status: ChatStatus | null;
  responseIntent: "answer" | "express";
  understoodQuestions: string[];
  facts: (ChatFact & { day: ReturnType<typeof raunaDate>; time: string })[];
  evidence: "available" | "forgotten" | "no-breakfast-yet" | "not-requested";
}

function timeOfDay(time: WorldTime): string {
  const local = time % daySeconds;
  return [Math.floor(local / 3600), Math.floor(local / 60) % 60]
    .map(value => String(value).padStart(2, "0")).join(":");
}

export function chatDates(now: WorldTime) {
  const today = Math.floor(now / daySeconds) * daySeconds;
  return {
    now,
    today: { from: today, to: now },
    yesterday: today >= daySeconds ? { from: today - daySeconds, to: today - 1 } : null,
    dayBeforeYesterday: today >= 2 * daySeconds
      ? { from: today - 2 * daySeconds, to: today - daySeconds - 1 } : null,
  };
}

const kinds: Record<string, ChatActivity> = { meal: "consume", school: "school", rest: "rest", sleep: "sleep" };

export function buildChatContext(
  question: string,
  recent: ConversationMessage[],
  understanding: Understanding,
  now: WorldTime,
  status: ChatStatus | null,
  records: ChatRecords,
): ChatContext {
  const { today, yesterday } = chatDates(now);
  const facts = new Map<number, ChatFact>();
  let noBreakfastYet = false;
  for (const query of understanding.memoryQueries) {
    const historical = query.from === undefined && query.to === undefined;
    const from = query.from ?? 0;
    const through = Math.min(query.to ?? now, now);
    if (from > through) continue;
    const kind = query.tags.length === 1 ? kinds[query.tags[0]] : undefined;
    const remaining = factLimit - facts.size;
    if (!remaining) break;

    const activityStart = Math.max(from, yesterday?.from ?? today.from);
    const activities = historical || activityStart > through ? [] :
      records.activities(activityStart, through, kind, remaining)
        .filter(fact => query.tags.length === 0 || query.tags.includes("activity") ||
          query.tags.some(tag => kinds[tag] === fact.kind));
    for (const fact of activities) facts.set(fact.id, fact);
    if ((!kind || kind === "consume") && (!activities.length || historical) &&
        (query.tags.length === 0 || query.tags.includes("activity") || query.tags.includes("meal"))) {
      for (const memory of records.mealMemories(now, from, through, Math.min(memoryLimit, factLimit - facts.size))) {
        facts.set(memory.id, memory);
      }
    }
    if (status && kind === "consume" && from >= today.from && !activities.length && !historical) {
      noBreakfastYet = true;
    }
  }
  return {
    question,
    recent,
    now: { date: raunaDate(now), time: timeOfDay(now) },
    status,
    responseIntent: understanding.acts.includes("ask") ? "answer" : "express",
    understoodQuestions: understanding.questions,
    facts: [...facts.values()].map(fact => ({ ...fact, day: raunaDate(fact.at), time: timeOfDay(fact.at) })),
    evidence: facts.size ? "available"
      : noBreakfastYet ? "no-breakfast-yet"
      : understanding.memoryQueries.length ? "forgotten" : "not-requested",
  };
}
