type IncomingMetadata = {
  eventId: string;
  messageId: string;
  // The LINE group, or the person in a one-to-one chat.
  conversationId: string;
  occurredAtMs: number;
};

export type IncomingEvent = IncomingMetadata & (
  | { kind: "create"; text: string; senderId: string }
  | { kind: "delete" }
);

export type Contact = { id: string; display_name: string };

export type InboxChange =
  | {
      seq: number;
      type: "message.created";
      message: {
        id: string;
        conversation_id: string;
        text: string;
        occurred_at_ms: number;
      } & ({ direction: "incoming"; status: "received" } | { direction: "outgoing"; status: "sent" });
    }
  | {
      seq: number;
      type: "message.deleted";
      message_id: string;
      conversation_id: string;
      occurred_at_ms: number;
    };
