import { daySeconds, raunaDate, type WorldTime } from "../domain/time.js";
import type { MemoryId } from "../domain/memory.js";
import { ageAt, gradeAt, schoolGrade } from "../domain/birthday.js";
import { birthdays } from "../config/family.js";
import type { ConversationMessage, Understanding } from "./understanding.js";

const activityLimit = 8;
const memoryLimit = 5;

// The agreed character description is recorded in worldbuilding/daily-life/README.md.
export const milnaProfile = {
  name: "ミルナ", firstPerson: "わたし",
  personality: "好奇心旺盛で少し負けず嫌い",
  interests: ["読書", "森林観察", "工作"],
  favoriteFood: "木の実の焼き菓子",
};

function gradeLabel(grade: number): string | null {
  const stage = schoolGrade(grade);
  return stage ? `${stage.school}の${stage.grade}年生` : null;
}

/** Milna's profile on a given world day. Her age and school grade follow her birthday. */
export function milnaProfileAt(at: WorldTime) {
  return { name: milnaProfile.name, firstPerson: milnaProfile.firstPerson, age: ageAt(birthdays.milna, at), grade: gradeLabel(gradeAt(birthdays.milna, at)),
    personality: milnaProfile.personality, interests: milnaProfile.interests, favoriteFood: milnaProfile.favoriteFood };
}

export type ChatActivity = "consume" | "school" | "rest" | "sleep";

export interface ChatFact {
  id: MemoryId;
  source: "activity" | "memory";
  kind: ChatActivity | "experience";
  at: WorldTime | null;
  text: string;
}

export interface ChatStatus {
  occupied: "home" | "school" | "rest" | "sleep";
  room?: "bedroom" | "kitchen";
  energy: number;
  fatigue: number;
  sweetPreference: number;
}

export interface ChatRecords {
  activities(from: number, through: number, limit: number): ChatFact[];
  memories(at: WorldTime, from: number | undefined, through: number | undefined, tags: string[], limit: number): ChatFact[];
}

export interface ChatContext {
  question: string;
  recent: ConversationMessage[];
  profile: ReturnType<typeof milnaProfileAt>;
  now: { date: ReturnType<typeof raunaDate>; time: string };
  status: (ChatStatus & { breakfastToday: "食べた" | "まだ食べていない" }) | null;
  facts: (ChatFact & { day: ReturnType<typeof raunaDate> | null; time: string | null; relativeDay: string })[];
  understoodMemoryQuestions?: string[];
  memorySearch: "not-requested" | "found" | "empty";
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

export function requestsOlderMemory(question: string, recent: ConversationMessage[] = []): boolean {
  if (/一昨日|おととい|先週|先月|去年|数日前|[３-９3-9三四五六七八九]日前/.test(question)) return true;
  if (/今日|きょう|今朝|昨日|きのう/.test(question)) return false;
  if (/昔|以前|この前|前に|思い出|覚えて(?:る|いる|ます|た)|知り合|出会|初めて話/.test(question)) return true;
  if (!/^(?:それ|その|あれ|あの|おいしかった|美味しかった)/.test(question.trim())) return false;
  const previous = [...recent].reverse().find(message => message.role === "user");
  return previous ? requestsOlderMemory(previous.text) : false;
}

export function buildChatContext(
  question: string,
  recent: ConversationMessage[],
  memoryRequest: Understanding | null,
  now: WorldTime,
  status: ChatStatus | null,
  records: ChatRecords,
): ChatContext {
  const { today, yesterday } = chatDates(now);
  const activities = records.activities(yesterday?.from ?? today.from, now, activityLimit);
  const memories = new Map<MemoryId, ChatFact>();
  for (const query of memoryRequest?.memoryQueries ?? []) {
    const remaining = memoryLimit - memories.size;
    if (!remaining) break;
    if (query.from !== undefined && query.from > now) continue;
    const tags = [...new Set(query.tags.filter(tag => tag !== "activity"))];
    for (const memory of records.memories(now, query.from, query.to, tags, remaining)) {
      memories.set(memory.id, memory);
    }
  }
  // A memory uses its original activity ID. Prefer the actual activity when both are available.
  const facts = new Map(memories);
  for (const activity of activities) facts.set(activity.id, activity);
  return {
    question,
    recent,
    profile: milnaProfileAt(now),
    now: { date: raunaDate(now), time: timeOfDay(now) },
    status: status && {
      ...status,
      breakfastToday: activities.some(fact => fact.kind === "consume" && fact.at !== null && fact.at >= today.from)
        ? "食べた" : "まだ食べていない",
    },
    facts: [...facts.values()].map(fact => ({
      ...fact, day: fact.at === null ? null : raunaDate(fact.at),
      time: fact.at === null ? null : timeOfDay(fact.at),
      relativeDay: fact.at === null ? "日付不明" : fact.at >= today.from ? "今日"
        : yesterday && fact.at >= yesterday.from ? "昨日" : "一昨日以前",
    })),
    ...(memoryRequest ? { understoodMemoryQuestions: memoryRequest.questions } : {}),
    memorySearch: memoryRequest ? memories.size ? "found" : "empty" : "not-requested",
  };
}
