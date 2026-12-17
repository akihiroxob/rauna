const acts = ["greet", "ask", "inform", "express", "request", "correct", "farewell"] as const;
const tags = ["meal", "school", "rest", "sleep", "activity"] as const;
const periods = ["today", "yesterday", "dayBeforeYesterday", "any"] as const;

type DayRange = { from: number; to: number };
type SearchDates = Record<Exclude<typeof periods[number], "any">, DayRange | null>;

export interface ConversationMessage {
  role: "user" | "assistant";
  text: string;
}

export interface MemoryQuery {
  tags: string[];
  from?: number;
  to?: number;
}

export interface Understanding {
  acts: string[];
  topics: string[];
  claims: { subject: string; predicate: string; value: string | number | boolean | null }[];
  questions: string[];
  memoryQueries: MemoryQuery[];
}

const stringList = { type: "array", items: { type: "string" } };

export const understandingFormat = {
  type: "object",
  properties: {
    acts: { type: "array", items: { type: "string", enum: acts } },
    topics: stringList,
    claims: {
      type: "array", items: {
        type: "object",
        properties: {
          subject: { type: "string" }, predicate: { type: "string" },
          value: { type: ["string", "number", "boolean", "null"] },
        },
        required: ["subject", "predicate", "value"],
      },
    },
    questions: stringList,
    memoryQueries: {
      type: "array", items: {
        type: "object",
        properties: {
          tags: { type: "array", items: { type: "string", enum: tags } },
          period: { type: "string", enum: periods },
        },
        required: ["tags", "period"],
      },
    },
  },
  required: ["acts", "topics", "claims", "questions", "memoryQueries"],
};

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function strings(value: unknown, limit: number): value is string[] {
  return Array.isArray(value) && value.length <= limit &&
    value.every(item => typeof item === "string" && item.length <= 240);
}

export function readRecent(input: unknown): ConversationMessage[] | undefined {
  if (input === undefined) return [];
  if (!Array.isArray(input) || input.length > 20) return undefined;
  const messages: ConversationMessage[] = [];
  for (const item of input) {
    if (!record(item) || (item.role !== "user" && item.role !== "assistant") ||
        typeof item.text !== "string" || item.text.length > 300) return undefined;
    messages.push({ role: item.role, text: item.text });
  }
  return messages;
}

export function readUnderstanding(value: unknown, dates: SearchDates): Understanding | undefined {
  if (!record(value) || !strings(value.acts, 7) || !value.acts.every(act => acts.some(allowed => allowed === act)) ||
      !strings(value.topics, 8) || !strings(value.questions, 4) ||
      !Array.isArray(value.claims) || value.claims.length > 4 ||
      !Array.isArray(value.memoryQueries) || value.memoryQueries.length > 4) return undefined;

  const claims: Understanding["claims"] = [];
  for (const claim of value.claims) {
    if (!record(claim) || typeof claim.subject !== "string" || claim.subject.length > 240 ||
        typeof claim.predicate !== "string" || claim.predicate.length > 240) return undefined;
    const v = claim.value;
    if (v !== null && !(typeof v === "string" && v.length <= 240) &&
        !(typeof v === "number" && Number.isFinite(v)) && typeof v !== "boolean") return undefined;
    claims.push({ subject: claim.subject, predicate: claim.predicate, value: v });
  }

  const memoryQueries: MemoryQuery[] = [];
  for (const query of value.memoryQueries) {
    if (!record(query) || !strings(query.tags, 5) || !query.tags.every(tag => tags.some(allowed => allowed === tag))) return undefined;
    const period = periods.find(allowed => allowed === query.period);
    if (!period) return undefined;
    const range = period === "any" ? undefined : dates[period] ?? { from: 0, to: 0 };
    memoryQueries.push({ tags: query.tags, ...range });
  }
  return { acts: value.acts, topics: value.topics, claims, questions: value.questions, memoryQueries };
}
