import type { InboxRepository } from "../application/inbox.js";
import type { InboxChange, IncomingEvent } from "../domain/inbox.js";

const insertMessage = `
  INSERT INTO inbox_events (contact_id, webhook_id, line_message_id, kind, body, occurred_at_ms)
  SELECT c.id, ?1, ?2, 'create', ?3, ?4
  FROM contacts c JOIN devices d ON d.id = c.device_id
  WHERE c.line_user_id = ?5 AND c.enabled = 1 AND d.enabled = 1
    AND NOT EXISTS (
      SELECT 1 FROM inbox_events e
      WHERE e.contact_id = c.id AND e.line_message_id = ?2 AND e.kind = 'delete'
    )
  ON CONFLICT DO NOTHING
`;

const insertDeletion = `
  INSERT INTO inbox_events (contact_id, webhook_id, line_message_id, kind, occurred_at_ms)
  SELECT c.id, ?1, ?2, 'delete', ?3
  FROM contacts c JOIN devices d ON d.id = c.device_id
  WHERE c.line_user_id = ?4 AND (
    (c.enabled = 1 AND d.enabled = 1) OR EXISTS (
      SELECT 1 FROM inbox_events e
      WHERE e.contact_id = c.id AND e.line_message_id = ?2 AND e.kind = 'create'
    )
  )
  ON CONFLICT DO NOTHING
`;

const redactBody = `
  UPDATE inbox_events SET body = NULL
  WHERE line_message_id = ?1 AND kind = 'create' AND direction = 'incoming' AND body IS NOT NULL
    AND contact_id IN (SELECT id FROM contacts WHERE line_user_id = ?2)
    AND EXISTS (
      SELECT 1 FROM inbox_events e
      WHERE e.contact_id = inbox_events.contact_id AND e.line_message_id = ?1 AND e.kind = 'delete'
    )
`;

type InboxRow = {
  seq: number;
  contact_id: string;
  message_id: number;
  occurred_at_ms: number;
  direction: "incoming" | "outgoing";
} & ({ kind: "create"; body: string } | { kind: "delete"; body: null });

const syncQuery = `
  SELECT e.seq, e.contact_id, original.seq AS message_id, e.kind, e.body, e.occurred_at_ms, e.direction
  FROM inbox_events e
  JOIN contacts c ON c.id = e.contact_id
  JOIN devices d ON d.id = c.device_id
  JOIN inbox_events original
    ON original.contact_id = e.contact_id AND original.line_message_id = e.line_message_id
    AND original.kind = 'create'
  WHERE c.device_id = ?1 AND c.enabled = 1 AND d.enabled = 1 AND e.seq > ?2
    AND (e.kind = 'delete' OR e.body IS NOT NULL)
    AND (?4 = 1 OR e.direction = 'incoming')
  ORDER BY e.seq
  LIMIT ?3
`;

function toSyncEvent(row: InboxRow): InboxChange {
  const messageId = String(row.message_id);
  if (row.kind === "delete") {
    return {
      seq: row.seq, type: "message.deleted",
      message_id: messageId, conversation_id: row.contact_id, occurred_at_ms: row.occurred_at_ms,
    };
  }
  return {
    seq: row.seq,
    type: "message.created",
    message: {
      id: messageId, conversation_id: row.contact_id,
      text: row.body, occurred_at_ms: row.occurred_at_ms,
      ...(row.direction === "incoming"
        ? { direction: "incoming", status: "received" }
        : { direction: "outgoing", status: "sent" }),
    },
  };
}

export function d1Inbox(db: D1Database): InboxRepository {
  return {
    async saveIncoming(events) {
      const statements = events.flatMap((event: IncomingEvent) => {
        const { eventId, messageId, occurredAtMs, senderId } = event;
        if (event.kind === "create") {
          return [db.prepare(insertMessage).bind(eventId, messageId, event.text, occurredAtMs, senderId)];
        }
        return [
          db.prepare(insertDeletion).bind(eventId, messageId, occurredAtMs, senderId),
          db.prepare(redactBody).bind(messageId, senderId),
        ];
      });
      if (statements.length) await db.batch(statements);
    },
    async enabledDeviceId(tokenHash) {
      return db.prepare("SELECT id FROM devices WHERE token_hash = ? AND enabled = 1")
        .bind(tokenHash).first<string>("id");
    },
    async contacts(deviceId) {
      const { results } = await db.prepare(`
        SELECT c.id, c.display_name FROM contacts c JOIN devices d ON d.id = c.device_id
        WHERE c.device_id = ? AND c.enabled = 1 AND d.enabled = 1 ORDER BY c.id
      `).bind(deviceId).all<{ id: string; display_name: string }>();
      return results;
    },
    async changes(deviceId, after, count, includeSent) {
      const { results } = await db.prepare(syncQuery).bind(deviceId, after, count, Number(includeSent)).all<InboxRow>();
      return results.map(toSyncEvent);
    },
  };
}
