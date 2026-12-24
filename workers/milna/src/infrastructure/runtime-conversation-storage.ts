import {
  conversationEventId, conversationScope, readConversationInput, validRequestAge,
  type ConversationActivity, type ConversationInput, type ConversationMessage, type RuntimeReply,
} from "../application/runtime-conversation.js";
import { stableId } from "../domain/experience-learning.js";
import { nicknameQuestion } from "../application/nickname.js";
import { daySeconds, realTime, worldTime, type RealTime, type WorldTime } from "../domain/time.js";
import type { Observation } from "../domain/belief.js";
import { json, number, text, type Row } from "./runtime-sqlite-rows.js";

export interface PendingConversation {
  id: string;
  agentId: string;
  messageId: string;
  at: WorldTime;
  receivedAt: RealTime;
  ingress: number;
  status: "pending" | "processing" | "completed" | "failed";
  attempt: number;
  token: number;
  leaseUntil: RealTime | null;
  expectedCommitId: number | null;
  reply?: RuntimeReply;
  errorCode?: string;
}

export interface ConversationLease {
  event: PendingConversation;
  commitId: number;
  token: number;
  expiresAt: RealTime;
  exhausted: boolean;
}

export class ConversationConflict extends Error {
  constructor(readonly code: string) { super(code); }
}

function decode(row: Row): PendingConversation {
  const { messageId } = json<{ messageId: string }>(row, "payload_json");
  return {
    id: text(row, "id"), agentId: text(row, "agent_id"), messageId, at: worldTime(number(row, "occurred_at")),
    receivedAt: realTime(number(row, "received_at")), ingress: number(row, "ingress_order"),
    status: text(row, "status") as PendingConversation["status"], attempt: number(row, "attempt_count"), token: number(row, "fencing_token"),
    leaseUntil: row.lease_until === null ? null : realTime(number(row, "lease_until")),
    expectedCommitId: row.expected_commit_id === null ? null : number(row, "expected_commit_id"),
    ...(row.result_json !== null ? { reply: json<RuntimeReply>(row, "result_json") } : {}),
    ...(row.error_code !== null ? { errorCode: text(row, "error_code") } : {}),
  };
}

function eventRow(sql: SqlStorage, id: string): Row | undefined {
  return sql.exec<Row>("SELECT * FROM pending_events WHERE id=? AND type IN ('message_received','voice_request')", id).toArray()[0];
}

export function nextConversation(sql: SqlStorage, worldId: string): PendingConversation | undefined {
  const row = sql.exec<Row>(`SELECT * FROM pending_events WHERE world_id=? AND type IN ('message_received','voice_request') AND occurred_at IS NOT NULL
    AND status IN ('pending','processing') ORDER BY occurred_at,ingress_order LIMIT 1`, worldId).toArray()[0];
  return row && decode(row);
}

export function conversationResult(sql: SqlStorage, deviceId: string, requestId: string): PendingConversation | undefined {
  const row = eventRow(sql, conversationEventId(deviceId, requestId));
  return row && row.occurred_at !== null ? decode(row) : undefined;
}

export function acceptConversation(sql: SqlStorage, worldId: string, agentId: string, input: ConversationInput, desired: WorldTime, now: RealTime) {
  const id = conversationEventId(input.deviceId, input.requestId);
  const fingerprint = stableId([input.conversationId, input.text]);
  const existing = eventRow(sql, id);
  if (existing) {
    if (existing.type !== "message_received" || existing.request_fingerprint !== fingerprint) throw new ConversationConflict("REQUEST_CONFLICT");
    return decode(existing);
  }
  if (!validRequestAge(input.requestId, now)) throw new ConversationConflict("REQUEST_EXPIRED");
  const current = sql.exec<Row>(`SELECT r.*,c.simulated_to FROM runtime_state r JOIN simulation_commits c ON c.id=r.commit_id WHERE r.world_id=?`, worldId).one();
  const at = worldTime(Math.max(desired, number(current, "simulated_to")));
  const ingress = number(current, "next_ingress_order");
  const messageId = stableId([id, "incoming"]);
  const conversationId = conversationScope(input.deviceId, input.conversationId);
  sql.exec(`INSERT INTO messages (id,agent_id,conversation_id,sender_id,direction,content,occurred_at,received_at,external_scope,external_id,status,ingress_order)
    VALUES (?,?,?,?,'incoming',?,?,?,?,?,'accepted',?)`,
  messageId, agentId, conversationId, input.deviceId, input.text, at, now, input.deviceId, input.requestId, ingress);
  sql.exec(`INSERT INTO pending_events (id,world_id,agent_id,ingress_order,type,occurred_at,received_at,payload_json,schema_version,
    status,stage,attempt_count,fencing_token,retryable,request_fingerprint)
    VALUES (?,?,?,?,'message_received',?,?,?,1,'pending','ready',0,0,1,?)`,
  id, worldId, agentId, ingress, at, now, JSON.stringify({ messageId }), fingerprint);
  sql.exec("UPDATE runtime_state SET requested_target=max(requested_target,?),next_ingress_order=? WHERE world_id=?", at, ingress + 1, worldId);
  // Replays older than seven actual days are rejected independently of world time.
  sql.exec("DELETE FROM pending_events WHERE world_id=? AND type IN ('message_received','voice_request') AND status IN ('completed','failed') AND processed_at<=?",
    worldId, now - 30 * daySeconds * 1000);
  return decode(eventRow(sql, id)!);
}

export interface TranscriptionLease {
  id: string;
  token: number;
  expiresAt: RealTime;
}

export interface VoiceIdentity {
  deviceId: string; conversationId: string; requestId: string;
  /** Set when the device asked this question just before the recording. */
  asked?: "nickname";
}

// The audio adapter supplies the SHA-256 of the validated WAV. The database
// stores only that digest and the request identity until text is available.
export function beginTranscription(sql: SqlStorage, worldId: string, agentId: string, identity: VoiceIdentity, audioDigest: string, now: RealTime): TranscriptionLease | undefined {
  const input = readConversationInput({ ...identity, text: "transcribing" });
  if (!input || !/^[0-9a-f]{64}$/.test(audioDigest)) throw new ConversationConflict("INVALID_VOICE_REQUEST");
  const id = conversationEventId(input.deviceId, input.requestId);
  const fingerprint = stableId([input.conversationId, audioDigest]);
  const expiresAt = realTime(now + 60_000);
  const existing = eventRow(sql, id);
  if (existing) {
    if (existing.type !== "voice_request" || existing.request_fingerprint !== fingerprint) throw new ConversationConflict("REQUEST_CONFLICT");
    if (existing.stage !== "transcribing" || existing.status === "processing" && number(existing, "lease_until") > now) return;
    const attempt = number(existing, "attempt_count");
    if (attempt >= 2) {
      sql.exec("UPDATE pending_events SET status='failed',stage='terminal',processed_at=?,lease_until=NULL,retryable=0,error_code='TEMPORARY_FAILURE' WHERE id=?", now, id);
      return;
    }
    const token = number(existing, "fencing_token") + 1;
    sql.exec(`UPDATE pending_events SET status='processing',attempt_count=?,fencing_token=?,processing_started_at=?,lease_until=?,error_code=NULL WHERE id=?`,
      attempt + 1, token, now, expiresAt, id);
    return { id, token, expiresAt };
  }
  if (!validRequestAge(input.requestId, now)) throw new ConversationConflict("REQUEST_EXPIRED");
  const current = sql.exec<Row>("SELECT next_ingress_order FROM runtime_state WHERE world_id=?", worldId).one();
  const ingress = number(current, "next_ingress_order");
  sql.exec(`INSERT INTO pending_events (id,world_id,agent_id,ingress_order,type,received_at,payload_json,schema_version,status,stage,
    attempt_count,processing_started_at,lease_until,fencing_token,retryable,audio_sha256,request_fingerprint)
    VALUES (?,?,?,?,'voice_request',?,?,1,'processing','transcribing',1,?,?,1,1,?,?)`,
  id, worldId, agentId, ingress, now, JSON.stringify(identity), now, expiresAt, audioDigest, fingerprint);
  sql.exec("UPDATE runtime_state SET next_ingress_order=? WHERE world_id=?", ingress + 1, worldId);
  return { id, token: 1, expiresAt };
}

// A failed recognition can be retried only with the original audio. No audio
// bytes are retained, and expired invocations cannot change a newer attempt.
export function failTranscription(sql: SqlStorage, worldId: string, lease: TranscriptionLease, code: string, now: RealTime) {
  const row = eventRow(sql, lease.id);
  if (!row || row.world_id !== worldId || row.stage !== "transcribing" || row.status !== "processing" ||
      row.fencing_token !== lease.token || row.lease_until !== lease.expiresAt || now >= lease.expiresAt) return;
  const retry = code !== "NO_SPEECH" && number(row, "attempt_count") < 2;
  if (retry) {
    sql.exec("UPDATE pending_events SET status='pending',lease_until=NULL,error_code='REUPLOAD_REQUIRED' WHERE id=?", lease.id);
  } else {
    sql.exec("UPDATE pending_events SET status='failed',stage='terminal',processed_at=?,lease_until=NULL,retryable=0,error_code=? WHERE id=?", now, code, lease.id);
  }
}

export function voiceResult(sql: SqlStorage, deviceId: string, requestId: string, now: RealTime) {
  const row = eventRow(sql, conversationEventId(deviceId, requestId));
  if (!row || row.type !== "voice_request") return null;
  if (row.stage === "transcribing") {
    if (row.status === "processing" && number(row, "lease_until") > now) {
      return { requestId, status: "transcribing", retryable: false };
    }
    const retryable = number(row, "attempt_count") < 2;
    return { requestId, status: "failed", retryable, errorCode: retryable ? "REUPLOAD_REQUIRED" : "TEMPORARY_FAILURE" };
  }
  const transcript = row.occurred_at === null ? undefined :
    sql.exec<Row>("SELECT content FROM messages WHERE id=?", json<{ messageId: string }>(row, "payload_json").messageId).toArray()[0]?.content;
  return { requestId, status: text(row, "status"), transcript: typeof transcript === "string" ? transcript : undefined,
    occurredAt: row.occurred_at === null ? undefined : number(row, "occurred_at"),
    reply: row.result_json === null ? undefined : json<RuntimeReply>(row, "result_json"),
    errorCode: row.error_code === null ? undefined : text(row, "error_code"), retryable: number(row, "retryable") === 1 };
}

// The device can recover requests still being recognized or answered after
// waking. Terminal results remain available from the individual receipt URL.
export function pendingVoiceRequests(sql: SqlStorage, worldId: string, now: RealTime): string[] {
  return sql.exec<Row>(`SELECT payload_json FROM pending_events WHERE world_id=? AND type='voice_request'
    AND status IN ('pending','processing')
    AND (stage<>'transcribing' OR (attempt_count<2 AND received_at>?) OR lease_until>?)
    ORDER BY ingress_order`, worldId, now - 7 * daySeconds * 1000, now).toArray()
    .map(row => json<VoiceIdentity>(row, "payload_json").requestId);
}

export function acceptTranscript(sql: SqlStorage, worldId: string, lease: TranscriptionLease, transcript: string, desired: WorldTime, now: RealTime) {
  const row = eventRow(sql, lease.id);
  if (!row || row.world_id !== worldId || row.type !== "voice_request" || row.status !== "processing" || row.stage !== "transcribing" ||
      row.fencing_token !== lease.token || row.lease_until !== lease.expiresAt || now >= lease.expiresAt) {
    throw new ConversationConflict("STALE_TRANSCRIPTION_LEASE");
  }
  const voice = json<VoiceIdentity>(row, "payload_json");
  const input = readConversationInput({ ...voice, text: transcript });
  if (!input) throw new ConversationConflict("NO_SPEECH");
  const current = sql.exec<Row>(`SELECT r.*,c.simulated_to FROM runtime_state r JOIN simulation_commits c ON c.id=r.commit_id WHERE r.world_id=?`, worldId).one();
  const at = worldTime(Math.max(desired, number(current, "simulated_to")));
  // Assign the effective input order at transcription acceptance, so a slow
  // ASR never inserts a turn before messages already accepted at that cursor.
  let ingress = number(current, "next_ingress_order");
  const conversation = conversationScope(input.deviceId, input.conversationId);
  if (voice.asked === "nickname") {
    // The device spoke this question itself. Record it as Milna's words
    // before the answer, so the conversation reads in the order it happened.
    sql.exec(`INSERT INTO messages (id,agent_id,conversation_id,sender_id,direction,content,occurred_at,received_at,status,used_fact_ids_json,ingress_order)
      VALUES (?,?,?,?,'outgoing',?,?,?,'accepted','[]',?)`,
    stableId([lease.id, "asked"]), row.agent_id, conversation, row.agent_id, nicknameQuestion, at, now, ingress);
    ingress++;
  }
  const messageId = stableId([lease.id, "incoming"]);
  sql.exec(`INSERT INTO messages (id,agent_id,conversation_id,sender_id,direction,content,occurred_at,received_at,external_scope,external_id,status,ingress_order)
    VALUES (?,?,?,?,'incoming',?,?,?,?,?,'accepted',?)`,
  messageId, row.agent_id, conversation, input.deviceId,
  input.text, at, now, input.deviceId, input.requestId, ingress);
  sql.exec(`UPDATE pending_events SET occurred_at=?,ingress_order=?,payload_json=?,status='pending',stage='ready',
    attempt_count=0,processing_started_at=NULL,lease_until=NULL,expected_commit_id=NULL WHERE id=?`,
  at, ingress, JSON.stringify({ ...voice, messageId }), lease.id);
  sql.exec("UPDATE runtime_state SET requested_target=max(requested_target,?),next_ingress_order=? WHERE world_id=?", at, ingress + 1, worldId);
  return decode(eventRow(sql, lease.id)!);
}

export function claimConversation(sql: SqlStorage, worldId: string, now: RealTime): ConversationLease | undefined {
  const next = nextConversation(sql, worldId);
  if (!next) return;
  const current = sql.exec<Row>(`SELECT r.commit_id,c.simulated_to,c.phase FROM runtime_state r JOIN simulation_commits c ON c.id=r.commit_id WHERE r.world_id=?`, worldId).one();
  if (current.phase !== "conversation_barrier" || number(current, "simulated_to") !== next.at ||
      next.status === "processing" && next.leaseUntil !== null && next.leaseUntil > now) return;
  const commitId = number(current, "commit_id");
  const token = next.token + 1;
  const expiresAt = realTime(now + 60_000);
  const exhausted = next.attempt >= 2;
  sql.exec(`UPDATE pending_events SET status='processing',stage='thinking',attempt_count=?,processing_started_at=?,
    lease_until=?,fencing_token=?,expected_commit_id=? WHERE id=?`,
  Math.min(2, next.attempt + 1), now, expiresAt, token, commitId, next.id);
  return { event: decode(eventRow(sql, next.id)!), commitId, token, expiresAt, exhausted };
}

export function checkLease(sql: SqlStorage, worldId: string, lease: ConversationLease, now: RealTime, commitId = lease.commitId) {
  const row = eventRow(sql, lease.event.id);
  const current = sql.exec<Row>("SELECT commit_id FROM runtime_state WHERE world_id=?", worldId).one();
  if (!row || row.world_id !== worldId || row.status !== "processing" || row.stage !== "thinking" ||
      row.fencing_token !== lease.token || row.expected_commit_id !== lease.commitId ||
      row.lease_until !== lease.expiresAt || now >= lease.expiresAt || current.commit_id !== commitId) {
    throw new ConversationConflict("STALE_CONVERSATION_LEASE");
  }
  return row;
}

export function releaseAttempt(sql: SqlStorage, worldId: string, lease: ConversationLease, now: RealTime) {
  checkLease(sql, worldId, lease, now);
  if (lease.event.attempt >= 2) throw new Error("Conversation attempt exhausted");
  sql.exec(`UPDATE pending_events SET status='pending',stage='ready',lease_until=NULL,expected_commit_id=NULL
    WHERE id=?`, lease.event.id);
}

export function finishConversation(sql: SqlStorage, worldId: string, lease: ConversationLease, reply: RuntimeReply, now: RealTime, commitId: number) {
  checkLease(sql, worldId, lease, now, commitId);
  const incoming = sql.exec<Row>("SELECT * FROM messages WHERE id=?", lease.event.messageId).one();
  const id = stableId([lease.event.id, "outgoing"]);
  sql.exec(`INSERT INTO messages (id,agent_id,conversation_id,sender_id,direction,content,occurred_at,received_at,reply_to_id,status,used_fact_ids_json,ingress_order)
    VALUES (?,?,?,?,'outgoing',?,?,?,?,'accepted',?,?)`,
  id, lease.event.agentId, incoming.conversation_id, lease.event.agentId, reply.text, lease.event.at, now,
  lease.event.messageId, JSON.stringify(reply.usedFactIds), lease.event.ingress);
  sql.exec(`UPDATE pending_events SET status='completed',stage='terminal',processed_at=?,result_message_id=?,
    result_json=?,retryable=0,lease_until=NULL,error_code=NULL WHERE id=?`, now, id, JSON.stringify(reply), lease.event.id);
}

function decodeMessage(row: Row): ConversationMessage {
  return { id: text(row, "id"), direction: text(row, "direction") as ConversationMessage["direction"],
    at: worldTime(number(row, "occurred_at")), text: text(row, "content"),
    ...(row.used_fact_ids_json !== null ? { usedFactIds: json<string[]>(row, "used_fact_ids_json") } : {}) };
}

export function conversationMessages(sql: SqlStorage, event: PendingConversation) {
  const row = sql.exec<Row>("SELECT * FROM messages WHERE id=?", event.messageId).one();
  return { message: decodeMessage(row), sender: text(row, "sender_id"), recent: sql.exec<Row>(`SELECT * FROM messages
    WHERE agent_id=? AND conversation_id=? AND ingress_order<? AND status='accepted' AND occurred_at>? AND occurred_at<=?
    ORDER BY ingress_order DESC,direction DESC LIMIT 40`, event.agentId, row.conversation_id, event.ingress, event.at - 30 * daySeconds, event.at)
    .toArray().reverse().map(decodeMessage) };
}

export function conversationHistory(sql: SqlStorage, agentId: string, deviceId: string, conversationId: string) {
  return sql.exec<Row>(`SELECT * FROM messages WHERE agent_id=? AND conversation_id=? AND status='accepted'
    ORDER BY ingress_order DESC,direction DESC LIMIT 40`, agentId, conversationScope(deviceId, conversationId))
    .toArray().reverse().map(decodeMessage);
}

const actionText: Record<string, string> = {
  move: "移動した", grasp: "手に取った", place: "置いた", consume: "口にした", observe: "観察した", read: "読んだ", rest: "休んだ",
};

export function recentActivities(sql: SqlStorage, agentId: string, at: WorldTime): ConversationActivity[] {
  const from = Math.max(0, Math.floor(at / daySeconds) * daySeconds - daySeconds);
  // Exclude idle waits, the small steps of an action, predicted decisions and
  // raw world mutations. They would crowd out what Milna can talk about.
  // Keep the recorded labels, actual results and selected observations.
  return sql.exec<Row>(`SELECT id,occurred_at,type,kind,payload_json,details_json FROM agent_activities
    WHERE agent_id=? AND occurred_at>=? AND occurred_at<=? AND (
      (type='action' AND kind NOT IN ('wait','move','grasp','place') AND json_extract(payload_json,'$.status')='completed') OR
      (type='perception' AND (kind='weather' OR json_extract(payload_json,'$.fact.predicate')='nutrition.taste')
        AND json_extract(details_json,'$.accepted')=1))
    ORDER BY occurred_at DESC,sequence DESC LIMIT 200`, agentId, from, at).toArray().reverse().map(row => {
    const id = text(row, "id");
    const at = worldTime(number(row, "occurred_at"));
    const type = text(row, "type") as ConversationActivity["type"];
    const kind = text(row, "kind");
    const payload = json<{ status?: string; targetLabel?: string; locationId?: string; operation?: { targetId?: string; label?: string }; fact?: Observation; subjectLabel?: string; facts?: { text: string }[] }>(row, "payload_json");
    if (type === "action") return { id, at, type, kind, status: payload.status,
      targetLabel: payload.targetLabel, subjectId: payload.operation?.targetId,
      text: kind === "routine" ? (payload.operation?.label ?? "日課を行った") : `${payload.targetLabel ? payload.targetLabel + "を" : ""}${actionText[kind] ?? kind}` };
    if (type === "perception") return { id, at, type, kind, fact: payload.fact, subjectId: payload.fact?.subjectId,
      text: `${payload.subjectLabel ?? ""} ${payload.fact?.predicate}=${JSON.stringify(payload.fact?.value)}` };
    return { id, at, type, kind, text: payload.facts?.map(fact => fact.text).join("。") ?? "" };
  });
}
