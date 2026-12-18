import { WorkerEntrypoint } from "cloudflare:workers";
import { stableId } from "../domain/experience-learning.js";
import { readConversationInput } from "../application/runtime-conversation.js";
import type { MilnaRuntime } from "./milna-runtime.js";

interface Env { RUNTIME: DurableObjectNamespace<MilnaRuntime> }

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
    if (path === "/v1/rauna/voice" || path.startsWith("/v1/rauna/voice/")) return json({ code: "VOICE_UNAVAILABLE" }, 503);
    return json({ code: "NOT_FOUND" }, 404);
  }
}
