import type { ConversationContext } from "./runtime-conversation.js";

// The device asks this at the end of the first meeting (crates/app/src/meeting.rs).
// It marks the answer, and the Worker adds the question to the conversation
// before it, so the model reads the answer as a reply to Milna.
export const nicknameQuestion = "ねえ、あなたのこと、なんてよんだらいい？";
export const nicknamePredicate = "呼び名";

/** What the friend asked Milna to call them, if she was taught it. */
export function nicknameOf(context: ConversationContext): string | undefined {
  const fact = [...context.subjective.facts].reverse().find(fact => fact.subjectId === `person:${context.counterpartId}` &&
    fact.predicate === nicknamePredicate && fact.source === "testimony" && typeof fact.value === "string");
  return fact ? String(fact.value) : undefined;
}
