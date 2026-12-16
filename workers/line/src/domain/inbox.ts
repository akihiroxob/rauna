type IncomingMetadata = {
  eventId: string;
  messageId: string;
  senderId: string;
  occurredAtMs: number;
};

export type IncomingEvent = IncomingMetadata & (
  | { kind: "create"; text: string }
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
