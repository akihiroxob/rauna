import type { MemoryId } from "../domain/memory.js";

export interface ChatReply {
  text: string;
  usedFactIds: MemoryId[];
  source: "ollama" | "record" | "fallback";
}

export interface ChatTurn {
  requestId: string;
  question: string;
  reply: ChatReply;
}

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function isSessionId(value: unknown): value is string {
  return typeof value === "string" && uuid.test(value);
}

export function isPreviewDay(value: unknown): value is number {
  return typeof value === "number" && [0, 1, 2, 8].includes(value);
}
