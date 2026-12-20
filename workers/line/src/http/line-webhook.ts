import type { IncomingEvent } from "../domain/inbox.js";

const maxBodyBytes = 128 * 1024;
const maxEvents = 50;

type JsonObject = Record<string, unknown>;

function object(value: unknown): JsonObject | undefined {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return value as JsonObject;
  }
}

function identifier(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(value);
}

async function readBody(body: ReadableStream<Uint8Array> | null) {
  const bytes = new Uint8Array(maxBodyBytes);
  let length = 0;
  if (body) {
    const reader = body.getReader();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (length + value.length > maxBodyBytes) {
          await reader.cancel();
          return null;
        }
        bytes.set(value, length);
        length += value.length;
      }
    } finally {
      reader.releaseLock();
    }
  }
  return bytes.subarray(0, length);
}

function incomingEvents(events: unknown[]): IncomingEvent[] {
  const incoming: IncomingEvent[] = [];
  for (const rawEvent of events) {
    const event = object(rawEvent);
    const source = object(event?.source);
    const userId = source?.userId;
    const eventId = event?.webhookEventId;
    const timestamp = event?.timestamp;
    const conversationId = source?.type === "group" ? source.groupId : source?.type === "user" ? userId : undefined;
    if (!identifier(conversationId) || !identifier(eventId)) continue;
    // LINE may omit the person except when a message is sent.
    const senderId = identifier(userId) ? userId : undefined;
    if (typeof timestamp !== "number" || !Number.isSafeInteger(timestamp) || timestamp < 0) continue;

    if (event?.type === "message") {
      const message = object(event.message);
      if (senderId && message?.type === "text" && identifier(message.id) && typeof message.text === "string") {
        incoming.push({ kind: "create", eventId, messageId: message.id, text: message.text,
          occurredAtMs: timestamp, senderId, conversationId });
      }
    } else if (event?.type === "unsend") {
      const messageId = object(event.unsend)?.messageId;
      if (identifier(messageId)) {
        incoming.push({ kind: "delete", eventId, messageId, occurredAtMs: timestamp, conversationId });
      }
    }
  }
  return incoming;
}

export async function acceptWebhook(
  request: Request, secret: string | undefined, destination: string | undefined,
  receive: (events: IncomingEvent[]) => Promise<void>,
): Promise<200 | 400 | 401 | 403 | 413 | 503> {
  if (!secret) return 503;
  const signature = request.headers.get("x-line-signature");
  if (!signature || !/^[A-Za-z0-9+/]{43}=$/.test(signature)) return 401;
  const body = await readBody(request.body);
  if (!body) return 413;
  const key = await crypto.subtle.importKey(
    "raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["verify"],
  );
  const signatureBytes = Uint8Array.from(atob(signature), (character) => character.charCodeAt(0));
  if (!await crypto.subtle.verify("HMAC", key, signatureBytes, body)) return 401;

  let payload: JsonObject | undefined;
  try {
    payload = object(JSON.parse(new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(body)));
  } catch {
    return 400;
  }
  if (!payload || !Array.isArray(payload.events)) return 400;
  if (!destination) {
    // A signed console verification can identify the bot before a destination is configured.
    if (payload.events.length === 0 && identifier(payload.destination)) {
      console.info("LINE webhook destination:", payload.destination);
    }
    return 503;
  }
  if (payload.destination !== destination) return 403;
  if (payload.events.length > maxEvents) return 413;

  await receive(incomingEvents(payload.events));
  return 200;
}
