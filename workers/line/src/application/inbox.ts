import type { Contact, InboxChange, IncomingEvent } from "../domain/inbox.js";

export interface InboxRepository {
  saveIncoming(events: IncomingEvent[]): Promise<void>;
  enabledDeviceId(tokenHash: string): Promise<string | null>;
  contacts(deviceId: string): Promise<Contact[]>;
  changes(deviceId: string, after: number, count: number, includeSent: boolean): Promise<InboxChange[]>;
}

export async function authenticateDevice(repository: InboxRepository, authorization: string | undefined) {
  const token = /^Bearer ([A-Za-z0-9_-]{43})$/i.exec(authorization ?? "")?.[1];
  if (!token) return null;
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  const hex = Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, "0")).join("");
  return repository.enabledDeviceId(hex);
}

export async function syncInbox(repository: InboxRepository, deviceId: string, after: number, limit: number, includeSent: boolean) {
  const changes = await repository.changes(deviceId, after, limit + 1, includeSent);
  const events = changes.slice(0, limit);
  return {
    next_cursor: events.at(-1)?.seq ?? after,
    has_more: changes.length > limit,
    events,
  };
}
