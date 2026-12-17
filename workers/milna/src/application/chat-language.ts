import type { ChatContext, chatDates } from "./chat-context.js";
import type { ChatReply } from "./chat-session.js";
import type { ConversationMemoryIntent } from "./chat-testimony.js";
import type { ConversationMessage, Understanding } from "./understanding.js";

export type LanguageFailure = { failure: "unavailable" | "timeout" | "invalid-response" };
export type MemoryInterpretation = {
  memory: ConversationMemoryIntent;
  conversationReply?: Omit<ChatReply, "source">;
};

export interface ChatLanguage {
  understand(
    question: string, recent: ConversationMessage[], dates: ReturnType<typeof chatDates>,
    includeConversationMemory: boolean,
  ): Promise<{ understanding: Understanding } | MemoryInterpretation | LanguageFailure>;
  reply(
    context: ChatContext, includeConversationMemory: boolean,
  ): Promise<{ reply: Omit<ChatReply, "source"> } | MemoryInterpretation | LanguageFailure>;
}
