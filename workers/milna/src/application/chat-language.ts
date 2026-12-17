import type { ChatContext, chatDates } from "./chat-context.js";
import type { ChatReply } from "./chat-session.js";
import type { ConversationMemoryIntent } from "./chat-testimony.js";
import type { ConversationMessage, Understanding } from "./understanding.js";

export interface ChatLanguage {
  understand(
    question: string, recent: ConversationMessage[], dates: ReturnType<typeof chatDates>,
    includeConversationMemory: boolean,
  ): Promise<{ understanding: Understanding } | { memory: ConversationMemoryIntent } | undefined>;
  reply(
    context: ChatContext, includeConversationMemory: boolean,
  ): Promise<{ reply: Omit<ChatReply, "source"> } | { memory: ConversationMemoryIntent } | undefined>;
}
