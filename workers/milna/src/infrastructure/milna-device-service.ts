import { WorkerEntrypoint } from "cloudflare:workers";
import { stableId } from "../domain/experience-learning.js";
import { readConversationInput } from "../application/runtime-conversation.js";
import type { MilnaRuntime } from "./milna-runtime.js";
import { hasSignal, validateWav, whisper } from "./whisper.js";
import { convertKana, readReading } from "../application/kana-conversion.js";
import { runtimeModel, type RuntimeModelEnv } from "./runtime-model-config.js";

interface Env extends RuntimeModelEnv {
  RUNTIME: DurableObjectNamespace<MilnaRuntime>;
  MILNA_WHISPER_MODEL?: string;
  MILNA_TEST_TRANSCRIPT?: string;
}

// Existing D1 device IDs may be arbitrary strings. Derive a stable UUID-shaped
// conversation scope without exposing the original ID or bearer token.
export function deviceScope(deviceId: string): string {
  const hash = stableId(["rauna-device", deviceId]);
  return `${hash.slice(0,8)}-${hash.slice(8,12)}-4${hash.slice(13,16)}-8${hash.slice(17,20)}-${hash.slice(20,32)}`;
}

function json(value: unknown, status = 200) {
  return Response.json(value, { status, headers: { "Cache-Control": "no-store" } });
}

// Named entrypoint: reachable through the LINE service binding rather than
// the default public fetch route. Each authenticated device owns one DO.
export class MilnaDeviceService extends WorkerEntrypoint<Env> {
  async fetch(request: Request): Promise<Response> {
    const deviceId = request.headers.get("X-Rauna-Device-Id");
    if (!deviceId) return json({ code: "UNAUTHORIZED" }, 401);
    const scope = deviceScope(deviceId);
    const runtime = this.env.RUNTIME.getByName("device:" + scope);
    const path = new URL(request.url).pathname;
    if (request.method === "GET" && path === "/v1/rauna/session") return json(await runtime.deviceSession());
    if (request.method === "POST" && path === "/v1/rauna/convert") {
      const reading = readReading(await request.json().catch(() => null));
      if (!reading) return json({ code: "INVALID_READING" }, 400);
      const model = runtimeModel(this.env);
      if (!model) return json({ code: "CONVERSION_UNAVAILABLE" }, 503);
      try {
        return json({ candidates: await convertKana(model, reading) });
      } catch {
        return json({ code: "CONVERSION_UNAVAILABLE" }, 503);
      }
    }
    if (request.method === "POST" && path === "/v1/rauna/chat") {
      const body = await request.json().catch(() => null);
      const input = readConversationInput({ ...(body && typeof body === "object" ? body : {}), deviceId: scope });
      if (!input) return json({ code: "INVALID_CONVERSATION" }, 400);
      const result = await runtime.deviceChat(input);
      if (!result) return json({ code: "NOT_FOUND" }, 404);
      if ("code" in result) return json(result, 409);
      return json(result, result.status === "completed" || result.status === "failed" ? 200 : 202);
    }
    if (request.method === "GET" && path.startsWith("/v1/rauna/chat/")) {
      const requestId = path.slice("/v1/rauna/chat/".length);
      const input = readConversationInput({ deviceId: scope, conversationId: scope, requestId, text: "status" });
      if (!input) return json({ code: "INVALID_CONVERSATION" }, 400);
      const result = await runtime.chatResult(scope, input.requestId);
      return result ? json(result) : json({ code: "NOT_FOUND" }, 404);
    }
    if (request.method === "GET" && path.startsWith("/v1/rauna/voice/")) {
      const requestId = path.slice("/v1/rauna/voice/".length);
      const input = readConversationInput({ deviceId: scope, conversationId: scope, requestId, text: "status" });
      if (!input) {
        return json({ code: "INVALID_VOICE_REQUEST" }, 400);
      }
      const result = await runtime.deviceVoiceResult(scope, input.requestId);
      return result ? json(result) : json({ code: "NOT_FOUND" }, 404);
    }
    if (request.method === "POST" && path === "/v1/rauna/voice") {
      const identity = readConversationInput({ deviceId: scope,
        conversationId: request.headers.get("X-Conversation-Id"),
        requestId: request.headers.get("X-Request-Id"), text: "voice" });
      if (!identity || request.headers.get("Content-Type") !== "audio/wav") return json({ code: "INVALID_VOICE_REQUEST" }, 400);
      const wav = await request.arrayBuffer();
      const invalid = validateWav(wav);
      if (invalid) return json({ code: invalid }, invalid === "AUDIO_TOO_LARGE" ? 413 : 400);
      const fixture = this.env.LOCAL_DEMO === "1" ? this.env.MILNA_TEST_TRANSCRIPT : undefined;
      if (fixture === undefined && (!this.env.AI || !this.env.MILNA_WHISPER_MODEL)) return json({ code: "VOICE_UNAVAILABLE" }, 503);
      const digest = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", wav)), byte => byte.toString(16).padStart(2,"0")).join("");
      const { deviceId, conversationId, requestId } = identity;
      const asked = request.headers.get("X-Milna-Asked") === "nickname" ? { asked: "nickname" as const } : {};
      const started = await runtime.beginDeviceVoice({ deviceId, conversationId, requestId, ...asked }, digest);
      if ("code" in started) return json(started, 409);
      if (started.lease) {
        if (!hasSignal(wav)) await runtime.failDeviceVoice(started.lease, "NO_SPEECH");
        else {
          let transcript: string | undefined;
          try {
            transcript = fixture ?? await whisper(this.env.AI!, this.env.MILNA_WHISPER_MODEL!, wav);
          } catch {
            await runtime.failDeviceVoice(started.lease, "TEMPORARY_FAILURE");
          }
          if (transcript !== undefined) await runtime.finishDeviceVoice(started.lease, transcript);
        }
      }
      const result = await runtime.deviceVoiceResult(scope, requestId);
      if (!result) return json({ code: "NOT_FOUND" }, 404);
      if (result.status === "failed") return json(result, result.errorCode === "NO_SPEECH" ? 400 : result.retryable ? 503 : 200);
      return json(result, result.status === "completed" ? 200 : 202);
    }
    return json({ code: "NOT_FOUND" }, 404);
  }
}
