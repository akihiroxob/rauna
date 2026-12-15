import type { OutboxRepository } from "../application/send-message.js";

export function d1Outbox(db: D1Database): OutboxRepository {
  return {
    async reserve(deviceId, message, now) {
      const { retryKey, contactId, text } = message;
      const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
      const textHash = Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, "0")).join("");
      await db.prepare(`
        INSERT OR IGNORE INTO outgoing_requests
          (retry_key, contact_id, device_id, line_user_id, text_hash, first_attempt_ms)
        SELECT ?1, c.id, d.id, c.line_user_id, ?2, ?3
        FROM contacts c JOIN devices d ON d.id = c.device_id
        WHERE c.id = ?4 AND d.id = ?5 AND c.enabled = 1 AND d.enabled = 1
      `).bind(retryKey, textHash, now, contactId, deviceId).run();
      const row = await db.prepare(`
        SELECT c.line_user_id AS recipient, r.contact_id, r.device_id, r.line_user_id,
          r.text_hash, r.first_attempt_ms, r.sent_at_ms
        FROM contacts c JOIN devices d ON d.id = c.device_id
        LEFT JOIN outgoing_requests r ON r.retry_key = ?1
        WHERE c.id = ?2 AND d.id = ?3 AND c.enabled = 1 AND d.enabled = 1
      `).bind(retryKey, contactId, deviceId).first<{
        recipient: string; contact_id: string | null; device_id: string | null;
        line_user_id: string | null; text_hash: string | null; first_attempt_ms: number | null;
        sent_at_ms: number | null;
      }>();
      if (row === null) return { state: "no_contact" };
      if (row.contact_id !== contactId || row.device_id !== deviceId || row.line_user_id !== row.recipient
          || row.text_hash !== textHash || row.first_attempt_ms === null) return { state: "conflict" };
      if (row.sent_at_ms !== null) return { state: "sent" };
      return { state: "pending", lineUserId: row.recipient, firstAttemptMs: row.first_attempt_ms };
    },
    async recordSent({ retryKey, text }, now) {
      // A retry can reach here after LINE accepted the first request. Publish one event.
      const eventId = `outgoing:${retryKey}`;
      await db.batch([
        db.prepare(`
          INSERT INTO inbox_events (contact_id, webhook_id, line_message_id, kind, body, occurred_at_ms, direction)
          SELECT contact_id, ?1, ?1, 'create', ?2, ?3, 'outgoing'
          FROM outgoing_requests WHERE retry_key = ?4 AND sent_at_ms IS NULL
          ON CONFLICT DO NOTHING
        `).bind(eventId, text, now, retryKey),
        db.prepare("UPDATE outgoing_requests SET sent_at_ms = ? WHERE retry_key = ? AND sent_at_ms IS NULL")
          .bind(now, retryKey),
      ]);
    },
  };
}
