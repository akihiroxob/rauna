import type { ChatReply } from "./chat-session.js";

interface ClaimKey {
  subject: string;
  predicate: string;
}

export type ConversationMemoryIntent = ClaimKey & (
  | { kind: "claim"; value: string; requested: boolean }
  | { kind: "recall" }
);

export const defaultTestimonyRetentionDays = 7;

function readKey(value: unknown) {
  if (typeof value !== "string") return;
  const key = value.normalize("NFKC").trim();
  if (key && key.length <= 40) return key;
}

export function readConversationMemory(value: unknown, question: string): ConversationMemoryIntent | null | undefined {
  if (value === null || value === undefined) return null;
  if (typeof value !== "object" || !("kind" in value)) return;
  if (value.kind === "none") return null;
  if (!("subject" in value) || !("predicate" in value)) return;
  const subject = readKey(value.subject);
  const predicate = readKey(value.predicate);
  if (!subject || !predicate) return;
  if (value.kind === "recall") return { kind: "recall", subject, predicate };
  if (value.kind !== "claim" || !("value" in value) || typeof value.value !== "string") return;
  if (!("reason" in value) ||
      (value.reason !== "requested" && value.reason !== "preference" && value.reason !== "taught-knowledge")) return;
  const quote = value.value.trim();
  if (quote && quote.length <= 160 && question.includes(quote)) {
    return { kind: "claim", subject, predicate, value: quote, requested: value.reason === "requested" };
  }
}

export function testimonyReply(predicate: string, memory?: { id: string; text: string }): ChatReply {
  if (!memory) return { text: "うーん、思い出せないな。", usedFactIds: [], source: "record" };
  return { text: `「${predicate}」は「${memory.text}」って教えてくれたよ。`, usedFactIds: [memory.id], source: "record" };
}
