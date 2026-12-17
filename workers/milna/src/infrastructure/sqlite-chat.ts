import type { ChatReply, ChatTurn } from "../application/chat-session.js";
import { testimonyReply, type ConversationMemoryIntent } from "../application/chat-testimony.js";
import { daySeconds, type WorldTime } from "../domain/time.js";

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

export function createConversationMemorySchema(sql: SqlStorage, hasLegacyTestimony: boolean) {
  sql.exec(`ALTER TABLE demo_chat_turns ADD COLUMN memory_exchange INTEGER NOT NULL DEFAULT 0
    CHECK (memory_exchange IN (0, 1))`);
  sql.exec(`CREATE TABLE conversation_knowledge (
    memory_id TEXT NOT NULL UNIQUE REFERENCES memories(id) ON DELETE CASCADE,
    conversation_id TEXT NOT NULL,
    subject TEXT NOT NULL,
    predicate TEXT NOT NULL,
    source_request_id TEXT,
    PRIMARY KEY (conversation_id, subject, predicate)
  )`);
  if (!hasLegacyTestimony) return;
  // Version 8 saved the value without its original time or source request ID.
  sql.exec(`INSERT INTO memories (id, summary)
    SELECT 'testimony:' || conversation_id, favorite_flower FROM demo_chat_testimony`);
  sql.exec(`INSERT INTO conversation_knowledge (memory_id, conversation_id, subject, predicate)
    SELECT 'testimony:' || conversation_id, conversation_id, '相手', '好きな花' FROM demo_chat_testimony`);
  sql.exec(`UPDATE demo_chat_turns SET memory_exchange = 1
    WHERE json_extract(reply_json, '$.source') = 'record'
      AND (json_extract(reply_json, '$.usedFactIds[0]') = 'testimony:favorite-flower'
        OR json_extract(reply_json, '$.text') LIKE '%」が好きなんだね。覚えておくね！'
        OR json_extract(reply_json, '$.text') IN (
          '好きな花の記憶を消したよ。', 'うーん、好きな花は思い出せないな。',
          '会話画面で「今日」を選ぶと、好きな花を覚えたり思い出したりできるよ。'
        ))`);
  sql.exec("DROP TABLE demo_chat_testimony");
}

export class SqliteChat {
  constructor(private readonly storage: DurableObjectStorage) {}

  history(conversationId: string, daysLater: number, includeMemoryExchanges = true): ChatTurn[] {
    return this.storage.sql.exec<{
      request_id: string; question: string; reply_json: string;
    }>(`SELECT request_id, question, reply_json FROM demo_chat_turns
      WHERE conversation_id = ? AND days_later = ? AND reply_json IS NOT NULL
        AND (? = 1 OR memory_exchange = 0)
      ORDER BY sequence DESC LIMIT ?`, conversationId, daysLater, Number(includeMemoryExchanges), recentTurns)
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
      // A corrected or expired memory may still be visible in the transcript.
      // Keep these exchanges out of the model context so it cannot reuse a stale value.
      const recent = this.history(conversationId, daysLater, false)
        .flatMap(turn => [
          { role: "user" as const, text: turn.question },
          { role: "assistant" as const, text: turn.reply.text },
        ]);
      return { kind: "claimed", token, recent } as const;
    });
  }

  complete(conversationId: string, requestId: string, token: string, reply: ChatReply, now: number, memoryExchange = false) {
    return this.storage.sql.exec<{ sequence: number }>(`UPDATE demo_chat_turns
      SET reply_json = ?, memory_exchange = ?, claim_token = NULL, lease_until = NULL
      WHERE conversation_id = ? AND request_id = ? AND claim_token = ? AND lease_until > ?
      RETURNING sequence`, JSON.stringify(reply), Number(memoryExchange), conversationId, requestId, token, now)
      .toArray().length === 1;
  }

  completeTestimony(
    conversationId: string, requestId: string, token: string, request: ConversationMemoryIntent,
    now: number, at: WorldTime, daysLater: number, retentionDays: number, conversationReply?: ChatReply,
  ) {
    return this.storage.transactionSync(() => {
      const { sql } = this.storage;
      const key = [conversationId, request.subject, request.predicate] as const;
      if (request.kind === "recall") {
        const memory = sql.exec<{ id: string; text: string }>(`
          SELECT m.id, m.summary AS text FROM conversation_knowledge AS k
          JOIN memories AS m ON m.id = k.memory_id
          WHERE k.conversation_id = ? AND k.subject = ? AND k.predicate = ?
            AND (m.expires_at IS NULL OR m.expires_at > ?)`,
        ...key, at + daysLater * daySeconds).toArray()[0];
        const reply = testimonyReply(request.predicate, memory);
        return this.complete(conversationId, requestId, token, reply, now, true) ? reply : null;
      }

      const reply: ChatReply = request.requested
        ? {
          text: daysLater === 0 ? "教えてくれてありがとう。覚えておくね！" : "記憶を残すには「今日」を選んでね。",
          usedFactIds: [], source: "record",
        }
        : conversationReply ?? { text: "そうなんだ。教えてくれてありがとう！", usedFactIds: [], source: "record" };
      // The reply and the memory commit together under the existing request lease.
      if (!this.complete(conversationId, requestId, token, reply, now, true)) return null;
      if (daysLater !== 0) return reply;
      const previous = sql.exec<{ memory_id: string }>(`SELECT memory_id FROM conversation_knowledge
        WHERE conversation_id = ? AND subject = ? AND predicate = ?`, ...key).toArray()[0];
      const expiresAt = at + retentionDays * daySeconds;
      if (previous) {
        sql.exec("UPDATE memories SET summary = ?, occurred_at = ?, expires_at = ? WHERE id = ?",
          request.value, at, expiresAt, previous.memory_id);
        sql.exec("UPDATE conversation_knowledge SET source_request_id = ? WHERE memory_id = ?",
          requestId, previous.memory_id);
      } else {
        const id = `testimony:${crypto.randomUUID()}`;
        sql.exec("INSERT INTO memories (id, occurred_at, expires_at, summary) VALUES (?, ?, ?, ?)",
          id, at, expiresAt, request.value);
        sql.exec(`INSERT INTO conversation_knowledge (memory_id, conversation_id, subject, predicate, source_request_id)
          VALUES (?, ?, ?, ?, ?)`, id, ...key, requestId);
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
