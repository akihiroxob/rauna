// 本番のミルナと文字で話す確認用の画面。Mac の 127.0.0.1 だけで開き、
// 端末トークンはこのプロセスが持って LINE Worker へ中継する。ブラウザには渡さない。
import { createServer } from "node:http";
import { randomUUID } from "node:crypto";

const origin = process.env.RAUNA_INBOX_URL?.replace(/\/+$/, "");
const token = process.env.RAUNA_INBOX_TOKEN;
const port = Number(process.env.PORT ?? 8790);
if (!origin || !token) {
  console.error("RAUNA_INBOX_URL と RAUNA_INBOX_TOKEN を設定してください。");
  process.exit(1);
}
if (!/^https:\/\//.test(origin) && !/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(origin)) {
  console.error("RAUNA_INBOX_URL は HTTPS か、ループバックの HTTP にしてください。");
  process.exit(1);
}

const uuid7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

async function forward(method, path, body) {
  const response = await fetch(origin + path, {
    method,
    headers: { Authorization: `Bearer ${token}`, ...(body ? { "Content-Type": "application/json" } : {}) },
    body,
  });
  return { status: response.status, text: await response.text() };
}

async function readBody(request) {
  let size = 0;
  const chunks = [];
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 4096) throw new Error("too large");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

const server = createServer(async (request, response) => {
  const url = new URL(request.url, "http://127.0.0.1");
  const reply = (status, type, text) => {
    response.writeHead(status, { "Content-Type": type, "Cache-Control": "no-store" });
    response.end(text);
  };
  try {
    if (request.method === "GET" && url.pathname === "/") return reply(200, "text/html; charset=utf-8", page);
    if (request.method === "GET" && url.pathname === "/api/session") {
      const result = await forward("GET", "/v1/rauna/session");
      return reply(result.status, "application/json", result.text);
    }
    if (request.method === "POST" && url.pathname === "/api/chat") {
      const result = await forward("POST", "/v1/rauna/chat", await readBody(request));
      return reply(result.status, "application/json", result.text);
    }
    const id = /^\/api\/chat\/([^/]+)$/.exec(url.pathname)?.[1];
    if (request.method === "GET" && id && uuid7.test(id)) {
      const result = await forward("GET", `/v1/rauna/chat/${id}`);
      return reply(result.status, "application/json", result.text);
    }
    reply(404, "application/json", JSON.stringify({ code: "NOT_FOUND" }));
  } catch {
    reply(502, "application/json", JSON.stringify({ code: "PROXY_FAILED" }));
  }
});

server.listen(port, "127.0.0.1", () => {
  console.log(`本番のミルナとの会話確認: http://127.0.0.1:${port}/`);
  console.log(`接続先: ${new URL(origin).host}（会話はトークンの端末にいるミルナの記憶に残ります）`);
});

const page = String.raw`<!doctype html>
<html lang="ja">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>ミルナと話す（本番）</title>
<style>
  :root { --ink: #2f2a24; --muted: #8a8075; --paper: #f7f1e6; --card: #fffaf1; --gold: #c99a3b; --line: #e6dccb; }
  * { box-sizing: border-box; }
  body { margin: 0; font: 16px/1.6 "Hiragino Sans", system-ui, sans-serif; color: var(--ink); background: var(--paper); }
  main { max-width: 720px; margin: 0 auto; min-height: 100vh; display: flex; flex-direction: column; padding: 16px; gap: 12px; }
  header { display: flex; justify-content: space-between; align-items: baseline; gap: 12px; flex-wrap: wrap; }
  h1 { font-size: 18px; margin: 0; }
  .badge { font-size: 12px; color: #fff; background: #b4553f; border-radius: 999px; padding: 2px 10px; margin-left: 6px; vertical-align: 2px; }
  #world { font-size: 13px; color: var(--muted); }
  #chat { flex: 1; display: flex; flex-direction: column; gap: 10px; padding: 12px 0; overflow-y: auto; }
  .turn { display: flex; flex-direction: column; gap: 4px; }
  .bubble { max-width: 80%; padding: 8px 14px; border-radius: 16px; white-space: pre-wrap; word-break: break-word; }
  .mine { align-self: flex-end; background: var(--gold); color: #fff; border-bottom-right-radius: 4px; }
  .milna { align-self: flex-start; background: var(--card); border: 1px solid var(--line); border-bottom-left-radius: 4px; }
  .failed { border-color: #d9a08f; color: #9b3f2b; }
  .meta { align-self: flex-start; font-size: 12px; color: var(--muted); padding-left: 6px; }
  .meta code { font-size: 11px; }
  form { display: flex; gap: 8px; position: sticky; bottom: 0; background: var(--paper); padding: 8px 0 4px; }
  input { flex: 1; font: inherit; padding: 10px 14px; border: 1px solid var(--line); border-radius: 999px; background: #fff; }
  button { font: inherit; padding: 10px 18px; border: 0; border-radius: 999px; background: var(--ink); color: #fff; cursor: pointer; }
  button:disabled, input:disabled { opacity: .5; cursor: default; }
  #status { font-size: 13px; color: var(--muted); min-height: 1.6em; }
  .note { font-size: 12px; color: var(--muted); margin: 0; }
</style>
<main>
  <header>
    <h1>ミルナと話す<span class="badge">本番</span></h1>
    <span id="world">世界の様子を読み込んでいます…</span>
  </header>
  <p class="note">トークンの端末にいるミルナと話します。世界は端末ごとに分かれます。話した内容はそのミルナの記憶に残り、Workers AI の無料枠も使います。</p>
  <section id="chat" aria-live="polite"></section>
  <div id="status"></div>
  <form id="ask">
    <input id="text" maxlength="300" autocomplete="off" placeholder="ミルナに話しかける" required>
    <button id="send">送る</button>
  </form>
</main>
<script>
const chat = document.querySelector("#chat");
const form = document.querySelector("#ask");
const text = document.querySelector("#text");
const send = document.querySelector("#send");
const status = document.querySelector("#status");
const world = document.querySelector("#world");
const conversationKey = "rauna-chat-check-conversation";
const conversationId = localStorage.getItem(conversationKey) ?? crypto.randomUUID();
localStorage.setItem(conversationKey, conversationId);

const activities = { sleep: "眠っている", idle: "ひと休み中", rest: "休んでいる", consume: "食事中", school: "学校", move: "移動中" };
function requestId() {
  const time = Date.now().toString(16).padStart(12, "0");
  return time.slice(0, 8) + "-" + time.slice(8) + "-7" + crypto.randomUUID().slice(15);
}
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
async function api(path, body) {
  const response = await fetch(path, body === undefined ? {} : {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok && response.status !== 202) throw new Error(data.code ?? "HTTP " + response.status);
  return data;
}
async function showWorld() {
  try {
    const data = await api("/api/session");
    // 世界の時刻は日本時間の真夜中から数える。
    const time = new Date((data.worldNow % 86400) * 1000).toISOString().slice(11, 16);
    const doing = data.activityLabel ?? activities[data.activity] ?? data.activity;
    world.textContent = "ラウナ " + time + " · " + doing + (data.caughtUp ? "" : "（処理中）");
  } catch (error) {
    world.textContent = "世界の様子を読めませんでした（" + error.message + "）";
  }
}
function bubble(className, value) {
  const p = document.createElement("p");
  p.className = "bubble " + className;
  p.textContent = value;
  return p;
}
function meta(result, elapsed) {
  const line = document.createElement("div");
  line.className = "meta";
  const reply = result.reply ?? {};
  const calls = reply.model?.calls ?? [];
  const parts = [{ record: "記録から", fallback: "記録に基づく返答", model: "モデル" }[reply.source] ?? reply.source];
  if (reply.fallbackReason) parts.push("理由: " + reply.fallbackReason);
  if (calls.length) {
    const ms = calls.reduce((sum, call) => sum + (call.durationMs ?? 0), 0);
    parts.push(reply.model.name + " " + calls.length + "回 " + (ms / 1000).toFixed(1) + "秒");
  }
  parts.push("往復 " + (elapsed / 1000).toFixed(1) + "秒");
  line.textContent = parts.filter(Boolean).join(" · ");
  if (reply.usedFactIds?.length) {
    const code = document.createElement("code");
    code.textContent = " 根拠: " + reply.usedFactIds.join(", ");
    line.append(code);
  }
  return line;
}
async function talk(message) {
  const turn = document.createElement("div");
  turn.className = "turn";
  turn.append(bubble("mine", message));
  chat.append(turn);
  turn.scrollIntoView({ block: "end" });
  const started = performance.now();
  const draft = { conversationId, requestId: requestId(), text: message };
  status.textContent = "返事を待っています…";
  try {
    let result = await api("/api/chat", draft);
    for (let i = 0; i < 120 && (result.status === "pending" || result.status === "processing"); i++) {
      await delay(1000);
      result = await api("/api/chat/" + draft.requestId);
    }
    if (result.status !== "completed") throw new Error(result.errorCode ?? result.code ?? result.status ?? "失敗");
    turn.append(bubble("milna", result.reply.text), meta(result, performance.now() - started));
    status.textContent = "";
  } catch (error) {
    turn.append(bubble("milna failed", "返事を受け取れませんでした（" + error.message + "）"));
    status.textContent = "";
  }
  turn.scrollIntoView({ block: "end" });
  showWorld();
}
form.addEventListener("submit", async event => {
  event.preventDefault();
  const message = text.value.trim();
  if (!message) return;
  text.value = "";
  text.disabled = send.disabled = true;
  await talk(message);
  text.disabled = send.disabled = false;
  text.focus();
});
showWorld();
text.focus();
</script>
</html>`;
