import { daySeconds, raunaDate, type WorldTime } from "../domain/time.js";
const factLimit = 8;
const recentActivityDays = 2;

export type ChatActivity = "consume" | "school" | "rest" | "sleep";

export interface ChatFact {
  id: number;
  source: "activity" | "memory";
  kind: ChatActivity;
  at: WorldTime;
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
  activities(from: number, through: number, kind: ChatActivity | undefined, limit: number): ChatFact[];
  mealMemory(at: WorldTime, from: number, through: number): ChatFact | undefined;
}

export interface ChatContext {
  question: string;
  now: { date: ReturnType<typeof raunaDate>; time: string };
  status: ChatStatus | null;
  facts: (ChatFact & { day: ReturnType<typeof raunaDate>; time: string })[];
  evidence: "available" | "forgotten" | "no-breakfast-yet" | "not-requested";
}

function query(question: string) {
  const daysAgo = /一昨日|おととい/.test(question) ? 2 : /昨日|きのう/.test(question) ? 1 : 0;
  const food = /食べ|ごはん|ご飯|メニュー|朝食|リンゴ|りんご/.test(question);
  const past = daysAgo === 0 &&
    /昔|以前|前に|この前|覚えて|思い出/.test(question) && !/今日|きょう|今朝/.test(question);
  const school = /学校|授業/.test(question);
  const asksActivity = /何(?:を)?した|何(?:を)?して|なに(?:を)?した|なに(?:を)?して|過ご/.test(question);
  return { daysAgo, food, school, past, asksActivity };
}

function timeOfDay(time: WorldTime): string {
  const local = time % daySeconds;
  return [Math.floor(local / 3600), Math.floor(local / 60) % 60]
    .map(value => String(value).padStart(2, "0")).join(":");
}

export function buildChatContext(
  question: string,
  now: WorldTime,
  status: ChatStatus | null,
  records: ChatRecords,
): ChatContext {
  const { daysAgo, food, school, past, asksActivity } = query(question);
  const lookingForRecords = food || school || past || asksActivity || daysAgo > 0;
  const today = Math.floor(now / daySeconds) * daySeconds;
  const from = today - daysAgo * daySeconds;
  const through = Math.min(now, from + daySeconds - 1);
  const kind = food ? "consume" : school ? "school" : undefined;
  const facts = lookingForRecords && !past && from >= 0 && daysAgo < recentActivityDays
    ? records.activities(from, through, kind, factLimit)
    : [];
  if (!facts.length && !school && (food || past)) {
    const memory = past && daysAgo === 0
      ? records.mealMemory(now, 0, now)
      : from >= 0 ? records.mealMemory(now, from, through) : undefined;
    if (memory) facts.push(memory);
  }
  const noBreakfastYet = Boolean(status && food && !school && !past && daysAgo === 0 && !facts.length);
  return {
    question,
    now: { date: raunaDate(now), time: timeOfDay(now) },
    status,
    facts: facts.map(fact => ({ ...fact, day: raunaDate(fact.at), time: timeOfDay(fact.at) })),
    evidence: facts.length ? "available"
      : noBreakfastYet ? "no-breakfast-yet"
      : lookingForRecords ? "forgotten" : "not-requested",
  };
}
