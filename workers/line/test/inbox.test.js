import assert from "node:assert/strict";
import { createHash, createHmac } from "node:crypto";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";

const secret = "test-channel-secret";
const destination = "UtestBot";
const tokenA = Buffer.alloc(32, 1).toString("base64url");
const tokenB = Buffer.alloc(32, 2).toString("base64url");
const hash = (token) => createHash("sha256").update(token).digest("hex");

async function setup(t, configuredDestination = destination) {
  const worker = new Miniflare(convertV4MiniflareOptions({
    modules: true,
    scriptPath: ".build/worker.mjs",
    compatibilityDate: "2026-01-01",
    d1Databases: ["DB"],
    bindings: { LINE_CHANNEL_SECRET: secret, LINE_DESTINATION: configuredDestination },
  }));
  t.after(() => worker.dispose());
  const db = await worker.getD1Database("DB");
  const migration = await readFile(new URL("../migrations/0001_inbox.sql", import.meta.url), "utf8");
  await db.batch(migration.split(";").map((sql) => sql.trim()).filter(Boolean).map((sql) => db.prepare(sql)));
  const device = "INSERT INTO devices (id, token_hash, enabled) VALUES (?, ?, ?)";
  const contact = "INSERT INTO contacts (id, device_id, line_user_id, display_name, enabled) VALUES (?, ?, ?, ?, ?)";
  await db.batch([
    db.prepare(device).bind("device-a", hash(tokenA), 1),
    db.prepare(device).bind("device-b", hash(tokenB), 1),
    db.prepare(contact).bind("contact-a", "device-a", "Ualice", "アリス", 1),
    db.prepare(contact).bind("contact-b", "device-b", "Ubob", "ボブ", 1),
    db.prepare(contact).bind("contact-disabled", "device-a", "Udisabled", "非表示", 0),
  ]);
  const raw = (body, signature) => worker.dispatchFetch("http://localhost/webhooks/line", {
    method: "POST",
    body,
    headers: signature === undefined ? {} : { "x-line-signature": signature },
  });
  const sign = (body) => createHmac("sha256", secret).update(body).digest("base64");
  function webhook(events, address = destination) {
    const body = JSON.stringify({ destination: address, events }, null, 2);
    return raw(body, sign(body));
  }
  const get = (path, token) => worker.dispatchFetch("http://localhost" + path, {
    headers: token === undefined ? {} : { Authorization: "Bearer " + token },
  });
  return { db, raw, sign, webhook, get };
}

function message(eventId, messageId, text, userId = "Ualice", timestamp = 42) {
  return {
    type: "message",
    webhookEventId: eventId,
    timestamp,
    source: { type: "user", userId },
    message: { type: "text", id: messageId, text },
  };
}

function unsend(eventId, messageId, userId = "Ualice") {
  return {
    type: "unsend",
    webhookEventId: eventId,
    timestamp: 43,
    source: { type: "user", userId },
    unsend: { messageId },
  };
}

test("checks the exact signed bytes and configured destination", async (t) => {
  const { raw, sign, webhook } = await setup(t);
  const body = JSON.stringify({ destination, events: [] });
  assert.equal((await webhook([])).status, 200);
  assert.equal((await raw(body)).status, 401);
  assert.equal((await raw(body + " ", sign(body))).status, 401);
  assert.equal((await raw("{", sign("{"))).status, 400);
  assert.equal((await webhook([], "UotherBot")).status, 403);
  const oversized = " ".repeat(128 * 1024 + 1);
  assert.equal((await raw(oversized, sign(oversized))).status, 413);
  assert.equal((await webhook(Array(51).fill(null))).status, 413);
});

test("rejects incoming events until the destination is configured", async (t) => {
  const { db, raw, webhook } = await setup(t, "");
  assert.equal((await raw(JSON.stringify({ destination, events: [] }))).status, 401);
  assert.equal((await webhook([])).status, 503);
  assert.equal((await webhook([message("webhook-a", "10001", "届かない")])).status, 503);
  assert.equal(await db.prepare("SELECT count(*) FROM inbox_events").first("count(*)"), 0);
});

test("persists only allowed personal text and pages without replaying duplicates", async (t) => {
  const { db, webhook, get } = await setup(t);
  const first = message("webhook-a", "10001", "おかえり！", "Ualice", 42);
  const second = message("webhook-late", "10002", "あとでね", "Ualice", 10);
  const group = { ...message("webhook-group", "11111", "group"), source: { type: "group", userId: "Ualice" } };
  const photo = { ...message("webhook-photo", "88888", "ignored"), message: { type: "image", id: "88888" } };
  assert.equal((await webhook([
    first,
    group,
    photo,
    message("webhook-unknown", "66666", "unknown", "Uunknown"),
    message("webhook-disabled", "55555", "disabled", "Udisabled"),
    message("webhook-b", "70001", "ボブから", "Ubob"),
    second,
  ])).status, 200);
  assert.equal((await webhook([first, { ...second, webhookEventId: "another-envelope" }])).status, 200);
  assert.equal(await db.prepare("SELECT count(*) FROM inbox_events").first("count(*)"), 3);

  assert.equal((await get("/v1/contacts")).status, 401);
  assert.equal((await get("/v1/sync", Buffer.alloc(32, 3).toString("base64url"))).status, 401);
  assert.equal((await get("/v1/sync?after=-1", tokenA)).status, 400);
  const contacts = await get("/v1/contacts", tokenA);
  assert.equal(contacts.headers.get("cache-control"), "no-store");
  assert.deepEqual(await contacts.json(), { contacts: [{ id: "contact-a", display_name: "アリス" }] });
  const pageOne = await (await get("/v1/sync?limit=1", tokenA)).json();
  assert.equal(pageOne.has_more, true);
  assert.equal(pageOne.events.length, 1);
  assert.equal(pageOne.events[0].type, "message.created");
  assert.equal(pageOne.events[0].message.text, "おかえり！");
  assert.notEqual(pageOne.events[0].message.id, "10001");

  const pageTwo = await (await get(`/v1/sync?after=${pageOne.next_cursor}&limit=1`, tokenA)).json();
  assert.equal(pageTwo.has_more, false);
  assert.equal(pageTwo.events[0].message.text, "あとでね");
  assert.equal(pageTwo.events[0].message.occurred_at_ms, 10);
  const bob = await (await get("/v1/sync", tokenB)).json();
  assert.deepEqual(bob.events.map((event) => event.message.text), ["ボブから"]);

  await db.prepare("UPDATE devices SET enabled = 0 WHERE id = 'device-a'").run();
  assert.equal((await get("/v1/sync", tokenA)).status, 401);
});

test("propagates unsends and suppresses text that arrives after its unsend", async (t) => {
  const { db, webhook, get } = await setup(t);
  const first = message("created", "50001", "取り消す本文");
  assert.equal((await webhook([first])).status, 200);
  const before = await (await get("/v1/sync", tokenA)).json();
  const id = before.events[0].message.id;

  // The same external message ID is not enough to remove another sender's message.
  assert.equal((await webhook([unsend("other-sender", "50001", "Ubob")])).status, 200);
  assert.equal((await (await get("/v1/sync", tokenA)).json()).events[0].message.id, id);

  const removal = unsend("removed", "50001");
  assert.equal((await webhook([
    removal,
    unsend("removed-early", "50002"),
    message("created-late", "50002", "遅れて届いた本文"),
  ])).status, 200);
  assert.equal((await webhook([removal, first])).status, 200);
  const after = await (await get(`/v1/sync?after=${before.next_cursor}`, tokenA)).json();
  assert.deepEqual(after.events, [{
    seq: after.next_cursor,
    type: "message.deleted",
    message_id: id,
    conversation_id: "contact-a",
    occurred_at_ms: 43,
  }]);
  assert.deepEqual((await (await get("/v1/sync", tokenA)).json()).events, after.events);
  assert.equal(await db.prepare("SELECT count(body) AS bodies FROM inbox_events").first("bodies"), 0);
});

test("does not acknowledge a webhook when persistence fails", async (t) => {
  const { db, webhook } = await setup(t);
  await db.prepare(`
    CREATE TRIGGER fail_insert BEFORE INSERT ON inbox_events
    WHEN NEW.webhook_id = 'fails' BEGIN SELECT RAISE(ABORT, 'test'); END
  `).run();
  assert.equal((await webhook([message("valid", "60001", "first"), message("fails", "60002", "second")])).status, 503);
  assert.equal(await db.prepare("SELECT count(*) FROM inbox_events").first("count(*)"), 0);
  await db.prepare("DROP TRIGGER fail_insert").run();
  assert.equal((await webhook([message("valid", "60001", "first"), message("fails", "60002", "second")])).status, 200);
  assert.equal(await db.prepare("SELECT count(*) FROM inbox_events").first("count(*)"), 2);
});
