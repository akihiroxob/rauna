import { createHash, createHmac, randomBytes } from "node:crypto";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";

const port = 8787;
const token = randomBytes(32).toString("base64url");
const secret = "rauna-demo-channel";
const destination = "UdemoBot";
const worker = new Miniflare(convertV4MiniflareOptions({
  modules: true,
  scriptPath: ".build/worker.mjs",
  host: "127.0.0.1",
  port,
  compatibilityDate: "2026-01-01",
  d1Databases: ["DB"],
  bindings: {
    LINE_CHANNEL_SECRET: secret,
    LINE_DESTINATION: destination,
    LINE_CHANNEL_ACCESS_TOKEN: "local-demo-token",
  },
  outboundService: async (request) => {
    // Mac 内だけで LINE の受付を模す。実際の LINE アカウントへは送らない。
    if (request.url !== "https://api.line.me/v2/bot/message/push" || request.method !== "POST") {
      return new Response(null, { status: 404 });
    }
    const { to } = await request.json();
    return new Response(null, { status: to === "UdemoMama" ? 200 : 400 });
  },
}));

try {
  const db = await worker.getD1Database("DB");
  for (const migration of ["0001_inbox.sql", "0002_outbox.sql"]) {
    const schema = await readFile(new URL(`../migrations/${migration}`, import.meta.url), "utf8");
    await db.batch(schema.split(";").map((sql) => sql.trim()).filter(Boolean).map((sql) => db.prepare(sql)));
  }
  await db.batch([
    db.prepare("INSERT INTO devices (id, token_hash) VALUES (?, ?)")
      .bind("demo-device", createHash("sha256").update(token).digest("hex")),
    db.prepare("INSERT INTO contacts (id, device_id, line_user_id, display_name) VALUES (?, ?, ?, ?)")
      .bind("demo-mama", "demo-device", "UdemoMama", "ママ"),
  ]);
  const body = JSON.stringify({
    destination,
    events: [{
      type: "message",
      webhookEventId: "demo-event",
      timestamp: Date.now(),
      source: { type: "user", userId: "UdemoMama" },
      message: { type: "text", id: "10001", text: "おかえり！\nおやつは台所にあるよ。" },
    }],
  });
  const response = await worker.dispatchFetch(`http://127.0.0.1:${port}/webhooks/line`, {
    method: "POST",
    headers: { "x-line-signature": createHmac("sha256", secret).update(body).digest("base64") },
    body,
  });
  if (response.status !== 200) throw new Error(`Demo webhook returned HTTP ${response.status}`);
  const directory = await mkdtemp(join(tmpdir(), "rauna-inbox-demo-"));
  const quotedDirectory = "'" + directory.replaceAll("'", "'\\''") + "'";
  console.log(`RAUNA_DATA_DIR=${quotedDirectory} RAUNA_INBOX_URL=http://127.0.0.1:${port} RAUNA_INBOX_TOKEN=${token} cargo run --release --locked -p rauna-simulator -- --awake`);
  await new Promise((resolve) => {
    process.once("SIGINT", resolve);
    process.once("SIGTERM", resolve);
  });
} finally {
  await worker.dispose();
}
