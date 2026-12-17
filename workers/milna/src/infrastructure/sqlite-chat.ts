import type { ChatReply, ChatTurn } from "../application/chat-session.js";
import { readTestimonyRequest, testimonyReply, type TestimonyRequest } from "../application/chat-testimony.js";

const recentTurns = 10;
// The request can make two model calls, each with a 30-second deadline.
const claimMs = 75_000;

export function createChatSchema(sql: SqlStorage) {
  sql.exec(`CREATE TABLE demo_chat_turns (
    sequence INTEGER PRIMARY KEY,
    conversation_id TEXT NOT NULL,
    request_id TEXT NOT NULL,
    days_later INTEGER NOT NULL CHECK (days_later IN (0, 1, 2, 8)),
    question TEXT NOT NULL,
    reply_json TEXT,
    claim_token TEXT,
    lease_until INTEGER,
    UNIQUE (conversation_id, request_id),
    CHECK ((reply_json IS NULL AND claim_token IS NOT NULL AND lease_until IS NOT NULL)
        OR (reply_json IS NOT NULL AND claim_token IS NULL AND lease_until IS NULL))
  )`);
  sql.exec(`CREATE INDEX demo_chat_recent
    ON demo_chat_turns(conversation_id, days_later, sequence DESC)
    WHERE reply_json IS NOT NULL`);
}

export function createTestimonySchema(sql: SqlStorage) {
  sql.exec(`CREATE TABLE demo_chat_testimony (
    conversation_id TEXT PRIMARY KEY,
    favorite_flower TEXT NOT NULL
  )`);
}

export class SqliteChat {
  constructor(private readonly storage: DurableObjectStorage) {}

  history(conversationId: string, daysLater: number): ChatTurn[] {
    return this.storage.sql.exec<{
      request_id: string; question: string; reply_json: string;
    }>(`SELECT request_id, question, reply_json FROM demo_chat_turns
      WHERE conversation_id = ? AND days_later = ? AND reply_json IS NOT NULL
      ORDER BY sequence DESC LIMIT ?`, conversationId, daysLater, recentTurns)
      .toArray().reverse().map(row => ({
        requestId: row.request_id,
        question: row.question,
        reply: JSON.parse(row.reply_json) as ChatReply,
      }));
  }

  claim(conversationId: string, requestId: string, daysLater: number, question: string, now: number) {
    return this.storage.transactionSync(() => {
      const sql = this.storage.sql;
      const existing = sql.exec<{ question: string; days_later: number; reply_json: string | null }>(
        "SELECT question, days_later, reply_json FROM demo_chat_turns WHERE conversation_id = ? AND request_id = ?",
        conversationId, requestId,
      ).toArray()[0];
      if (existing && (existing.question !== question || existing.days_later !== daysLater)) {
        return { kind: "conflict" } as const;
      }
      if (existing?.reply_json) {
        return { kind: "saved", reply: JSON.parse(existing.reply_json) as ChatReply } as const;
      }
      const processing = sql.exec(
        "SELECT 1 FROM demo_chat_turns WHERE conversation_id = ? AND lease_until > ? LIMIT 1",
        conversationId, now,
      ).toArray().length > 0;
      if (processing) return { kind: "busy" } as const;

      sql.exec("DELETE FROM demo_chat_turns WHERE conversation_id = ? AND lease_until <= ?",
        conversationId, now);
      const token = crypto.randomUUID();
      sql.exec(`INSERT INTO demo_chat_turns (conversation_id, request_id, days_later, question, claim_token, lease_until)
        VALUES (?, ?, ?, ?, ?, ?)`, conversationId, requestId, daysLater, question, token, now + claimMs);
      // A corrected or forgotten testimony may still be visible in the transcript.
      // Keep these exchanges out of the model context so it cannot reuse a stale value.
      const recent = this.history(conversationId, daysLater)
        .filter(turn => !readTestimonyRequest(turn.question))
        .flatMap(turn => [
          { role: "user" as const, text: turn.question },
          { role: "assistant" as const, text: turn.reply.text },
        ]);
      return { kind: "claimed", token, recent } as const;
    });
  }

  complete(conversationId: string, requestId: string, token: string, reply: ChatReply, now: number) {
    return this.storage.sql.exec<{ sequence: number }>(`UPDATE demo_chat_turns
      SET reply_json = ?, claim_token = NULL, lease_until = NULL
      WHERE conversation_id = ? AND request_id = ? AND claim_token = ? AND lease_until > ?
      RETURNING sequence`, JSON.stringify(reply), conversationId, requestId, token, now).toArray().length === 1;
  }

  completeTestimony(conversationId: string, requestId: string, token: string, request: TestimonyRequest, now: number) {
    return this.storage.transactionSync(() => {
      const { sql } = this.storage;
      const flower = request.kind === "recall"
        ? sql.exec<{ favorite_flower: string }>(
          "SELECT favorite_flower FROM demo_chat_testimony WHERE conversation_id = ?", conversationId,
        ).toArray()[0]?.favorite_flower
        : undefined;
      const reply = testimonyReply(request, flower);
      // The reply and the change to memory commit together under the existing request lease.
      if (!this.complete(conversationId, requestId, token, reply, now)) return null;
      if (request.kind === "remember") {
        sql.exec(`INSERT INTO demo_chat_testimony (conversation_id, favorite_flower) VALUES (?, ?)
          ON CONFLICT (conversation_id) DO UPDATE SET favorite_flower = excluded.favorite_flower`,
        conversationId, request.flower);
      } else if (request.kind === "forget") {
        sql.exec("DELETE FROM demo_chat_testimony WHERE conversation_id = ?", conversationId);
      }
      return reply;
    });
  }

  release(conversationId: string, requestId: string, token: string) {
    this.storage.sql.exec(
      "DELETE FROM demo_chat_turns WHERE conversation_id = ? AND request_id = ? AND claim_token = ?",
      conversationId, requestId, token,
    );
  }
}
