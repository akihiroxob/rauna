export type OutgoingMessage = { retryKey: string; contactId: string; text: string };

export interface OutboxRepository {
  reserve(deviceId: string, message: OutgoingMessage, now: number): Promise<
    | { state: "no_contact" | "conflict" | "sent" }
    | { state: "pending"; lineUserId: string; firstAttemptMs: number }
  >;
  recordSent(message: OutgoingMessage, now: number): Promise<void>;
}

export async function sendMessage(
  outbox: OutboxRepository,
  push: (recipient: string, message: OutgoingMessage) => Promise<boolean>,
  deviceId: string,
  message: OutgoingMessage,
) {
  const now = Date.now();
  const attempt = await outbox.reserve(deviceId, message, now);
  if (attempt.state === "no_contact") return 404;
  if (attempt.state === "conflict") return 409;
  if (attempt.state === "sent") return 204;
  if (attempt.state !== "pending") return 503;
  // LINE keeps retry keys for 24 hours. Leave a margin before the key can send again.
  if (now - attempt.firstAttemptMs >= 23 * 60 * 60 * 1000) return 409;
  if (!await push(attempt.lineUserId, message)) return 502;
  await outbox.recordSent(message, Date.now());
  return 204;
}
