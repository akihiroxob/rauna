import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";

test("authenticated LINE gateway isolates Milna worlds and rejects revoked devices", async t => {
  const mf = new Miniflare(convertV4MiniflareOptions({ workers: [
    { name: "rauna-line", modules: true, scriptPath: ".build/worker.mjs", compatibilityDate: "2026-01-01",
      d1Databases: ["DB"], serviceBindings: { MILNA: { name: "rauna-milna", entrypoint: "MilnaDeviceService" } } },
    { name: "rauna-milna", modules: true, script: await readFile("../milna/.build/worker.mjs", "utf8"), compatibilityDate: "2026-01-01",
      bindings: { LOCAL_DEMO: "1", MILNA_TEST_TRANSCRIPT: "こんにちは！" },
      durableObjects: { WORLDS: { className: "MilnaWorld", useSQLite: true }, RUNTIME: { className: "MilnaRuntime", useSQLite: true } } },
  ] }));
  t.after(() => mf.dispose());
  const db = await mf.getD1Database("DB", "rauna-line");
  for (const file of ["0001_inbox.sql", "0002_outbox.sql"]) {
    const schema = await readFile(new URL("../migrations/" + file, import.meta.url), "utf8");
    await db.batch(schema.split(";").map(s => s.trim()).filter(Boolean).map(s => db.prepare(s)));
  }
  const tokens = [Buffer.alloc(32, 7).toString("base64url"), Buffer.alloc(32, 8).toString("base64url")];
  for (let i = 0; i < tokens.length; i++) {
    await db.prepare("INSERT INTO devices(id,token_hash) VALUES(?,?)").bind("device-" + i, createHash("sha256").update(tokens[i]).digest("hex")).run();
  }
  function request(path, token, body) {
    return mf.dispatchFetch("http://localhost" + path, { method: body ? "POST" : "GET",
      headers: { ...(token ? { Authorization: "Bearer " + token } : {}), "X-Rauna-Device-Id": "device-0", "Content-Type": "application/json" },
      ...(body ? { body: JSON.stringify(body) } : {}) });
  }
  assert.equal((await request("/v1/rauna/session")).status, 401);
  const session = await request("/v1/rauna/session", tokens[0]);
  assert.equal(session.status, 200, await session.clone().text());
  const state = await session.json();
  assert.ok(state.cursor >= Math.floor(state.worldNow / 86400) * 86400);
  assert.ok(state.scheduleId);
  assert.ok(["pajamas", "home", "uniform", "casual"].includes(state.wear));
  assert.deepEqual(state.pendingVoiceRequestIds, []);
  assert.ok(Math.abs(state.worldNow - Math.floor((Date.now() - Date.UTC(2025, 11, 31, 15)) / 1000)) < 5);
  const direct = await mf.getWorker("rauna-milna");
  assert.equal((await direct.fetch("http://localhost/v1/rauna/session", { headers: { "X-Rauna-Device-Id": "device-0" } })).status, 404);
  const time = Date.now().toString(16).padStart(12,"0");
  const requestId = time.slice(0,8) + "-" + time.slice(8) + "-7" + randomUUID().slice(15);
  const body = { conversationId: randomUUID(), requestId, text: "こんにちは！", deviceId: "device-1" };
  const sent = await request("/v1/rauna/chat", tokens[0], body);
  assert.ok([200,202].includes(sent.status), await sent.clone().text());
  const result = await request("/v1/rauna/chat/" + requestId, tokens[0]);
  assert.equal(result.status, 200);
  assert.equal((await request("/v1/rauna/chat/" + requestId, tokens[1])).status, 404);
  assert.equal((await request("/v1/contacts", tokens[0])).status, 200);
  assert.equal((await request("/v1/sync", tokens[0])).status, 200);
  const voiceId = time.slice(0,8) + "-" + time.slice(8) + "-7" + randomUUID().slice(15);
  const wav = Buffer.alloc(44 + 3200);
  wav.write("RIFF"); wav.writeUInt32LE(wav.length - 8, 4); wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(16000, 24); wav.writeUInt32LE(32000, 28);
  wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write("data", 36);
  wav.writeUInt32LE(wav.length - 44, 40); wav.writeInt16LE(1000, 44);
  const voice = (audio, id = voiceId, token = tokens[0]) => mf.dispatchFetch("http://localhost/v1/rauna/voice", {
    method: "POST", headers: { Authorization: "Bearer " + token, "Content-Type": "audio/wav",
      "X-Request-Id": id, "X-Conversation-Id": body.conversationId }, body: audio,
  });
  // Conversion needs a model, which this offline fixture does not have.
  assert.equal((await request("/v1/rauna/convert", undefined, { reading: "はし" })).status, 401);
  assert.equal((await request("/v1/rauna/convert", tokens[0], { reading: "" })).status, 400);
  assert.equal((await request("/v1/rauna/convert", tokens[0], { reading: "はし" })).status, 503);
  const accepted = await voice(wav);
  assert.equal(accepted.status, 202, await accepted.clone().text());
  assert.equal((await accepted.json()).transcript, "こんにちは！");
  const duplicate = await voice(wav);
  assert.ok([200, 202].includes(duplicate.status), await duplicate.clone().text());
  assert.equal((await duplicate.json()).transcript, "こんにちは！");
  const changed = Buffer.from(wav); changed.writeInt16LE(2000, 44);
  assert.equal((await voice(changed)).status, 409);
  assert.equal((await voice(Buffer.alloc(44))).status, 400);
  assert.equal((await voice(Buffer.alloc(480045))).status, 413);
  assert.equal((await request("/v1/rauna/voice/" + voiceId, tokens[1])).status, 404);
  const silence = Buffer.from(wav); silence.fill(0, 44);
  const silenceId = time.slice(0,8) + "-" + time.slice(8) + "-7" + randomUUID().slice(15);
  const silent = await voice(silence, silenceId);
  assert.equal(silent.status, 400, await silent.clone().text());
  assert.equal((await silent.json()).errorCode, "NO_SPEECH");
  assert.equal((await request("/v1/rauna/voice/" + silenceId, tokens[0])).status, 200);
  await db.prepare("UPDATE devices SET enabled=0 WHERE id='device-0'").run();
  assert.equal((await request("/v1/rauna/chat/" + requestId, tokens[0])).status, 401);
  assert.equal((await request("/v1/sync", tokens[0])).status, 401);
  assert.equal((await request("/v1/rauna/session", tokens[1])).status, 200);
});
