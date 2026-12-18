type ChatMode = "ollama" | "scripted" | "runtime";

const modeNames: Record<ChatMode, string> = {
  ollama: "Ollama で会話",
  scripted: "定型文デモ",
  runtime: "生活シミュレーション · 会話テスト",
};

export const chatPage = (mode: ChatMode, model?: string) => `<!doctype html>
<html lang="ja">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>ミルナとの会話 · ${modeNames[mode]}</title>
<link rel="icon" href="data:,">
<style>
:root { color-scheme: dark; font: 16px/1.6 system-ui, sans-serif; background: #14182a; color: #fbf1dd; }
main { max-width: 42rem; margin: 3rem auto; padding: 0 1rem; }
header { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: .7rem; }
h1 { margin: 0; font-size: 1.6rem; }
button, input, select { font: inherit; padding: .6rem .85rem; border-radius: .65rem; }
button { border: 1px solid #e8b979; background: #e8b979; color: #191726; cursor: pointer; }
button:disabled { opacity: .6; cursor: wait; }
input { background: #1e243a; color: inherit; border: 1px solid #888da7; min-width: 0; }
#chat { min-height: 12rem; background: #1c2136; border: 1px solid #48516c; padding: 1rem; border-radius: 1rem; margin: 1rem 0; }
#chat p { max-width: 85%; width: fit-content; overflow-wrap: anywhere; background: #303955; padding: .65rem .9rem; border-radius: .7rem; margin: .6rem 0; }
#chat .mine { background: #e8b979; color: #191726; margin-left: auto; }
form { display: grid; grid-template-columns: 1fr auto; gap: .5rem; }
label { display: block; margin-bottom: .35rem; }
#status { min-height: 1.6rem; color: #e8b979; }
</style>
<script defer src="${mode === "runtime" ? "/demo/runtime/chat.js" : "/demo/chat.js"}"></script>
</head>
<body data-remember-conversation="${mode === "ollama"}">
<main>
<header><h1>ミルナとの会話</h1></header>
<p>${modeNames[mode]}${mode === "runtime" && model ? " · " + model.replace(/[^a-zA-Z0-9@/_:.-]/g, "") : ""}</p>
<p id="world-clock" aria-live="polite"></p>
<button type="button" id="advance">${mode === "runtime" ? "8分進める" : "一日の終わりまで進める"}</button>
<button type="button" id="morning">翌朝まで進める</button>
${mode === "ollama" ? `<label for="recall-day">記憶を試す日</label>
<select id="recall-day">
<option value="0">今日</option>
<option value="1">翌日</option>
<option value="2">2日後</option>
<option value="8">8日後</option>
</select>` : ""}
<section id="chat" role="log" aria-live="polite" aria-label="会話">
<p>朝なに食べた？　今日は何してた？</p>
</section>
<label for="question">ミルナに話しかける</label>
<form id="ask"><input id="question" maxlength="240" required autocomplete="off"><button id="send">送る</button></form>
<p id="status" role="status"></p>
</main>
</body>
</html>`;

export const chatScript = `
const form = document.querySelector("#ask");
const input = document.querySelector("#question");
const send = document.querySelector("#send");
const advance = document.querySelector("#advance");
const morning = document.querySelector("#morning");
const worldClock = document.querySelector("#world-clock");
const chat = document.querySelector("#chat");
const status = document.querySelector("#status");
const recallDay = document.querySelector("#recall-day");
const persistent = document.body.dataset.rememberConversation === "true";
const sessionKey = "rauna-milna-conversation";
const conversationId = persistent ? localStorage.getItem(sessionKey) ?? crypto.randomUUID() : null;
if (persistent) localStorage.setItem(sessionKey, conversationId);
const hint = chat.firstElementChild;
const displayed = new Set();
const day = () => Number(recallDay?.value ?? 0);
const draftKey = () => sessionKey + ":" + conversationId + ":" + day() + ":draft";

async function request(path, data) {
  const response = await fetch("/demo/" + path, {
    method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify(data)
  });
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    throw Object.assign(new Error(String(response.status)), { code: body?.code });
  }
  return response.json();
}

function line(text, mine = false) {
  const node = document.createElement("p");
  node.textContent = text;
  if (mine) node.className = "mine";
  chat.append(node);
}

function displayTurn(turn) {
  if (displayed.has(turn.requestId)) return;
  displayed.add(turn.requestId);
  line(turn.question, true);
  line(turn.reply.text);
}

function readDraft() {
  try {
    return JSON.parse(localStorage.getItem(draftKey()));
  } catch {
    return null;
  }
}

async function loadHistory() {
  if (!persistent) return;
  const query = new URLSearchParams({conversationId, daysLater: String(day())});
  const response = await fetch("/demo/chat/history?" + query);
  if (!response.ok) throw new Error("Could not read history");
  const { turns } = await response.json();
  displayed.clear();
  chat.replaceChildren(hint);
  turns.forEach(displayTurn);
  const draft = readDraft();
  if (draft && displayed.has(draft.requestId)) localStorage.removeItem(draftKey());
  input.value = readDraft()?.question ?? "";
}

function pending(value) {
  send.disabled = value;
  advance.disabled = value;
  morning.disabled = value;
  input.readOnly = value;
  if (recallDay) recallDay.disabled = value;
}

function showClock(simulatedTo) {
  const day = Math.floor(simulatedTo / 86400) + 1;
  const seconds = simulatedTo % 86400;
  const hour = String(Math.floor(seconds / 3600)).padStart(2, "0");
  const minute = String(Math.floor(seconds / 60) % 60).padStart(2, "0");
  worldClock.textContent = day + "日目 " + hour + ":" + minute;
}

async function loadClock() {
  try {
    const response = await fetch("/demo/world");
    if (response.ok) showClock((await response.json()).simulatedTo);
  } catch {
    worldClock.textContent = "現在の時刻を取得できませんでした。";
  }
}

loadClock();
async function showHistory() {
  pending(true);
  try {
    await loadHistory();
    status.textContent = "";
  } catch {
    status.textContent = "会話履歴を読み込めませんでした。";
  } finally {
    pending(false);
  }
}
showHistory();
recallDay?.addEventListener("change", showHistory);

form.addEventListener("submit", async event => {
  event.preventDefault();
  const text = input.value.trim();
  if (!text || send.disabled) return;
  pending(true);
  status.textContent = "ミルナの返事を待っています…";
  try {
    const previous = persistent ? readDraft() : null;
    const requestId = previous?.question === text ? previous.requestId : crypto.randomUUID();
    if (persistent) localStorage.setItem(draftKey(), JSON.stringify({requestId, question:text}));
    const reply = await request("chat", {
      text, daysLater: day(), ...(persistent ? {conversationId, requestId} : {}),
    });
    displayTurn({requestId, question:text, reply});
    if (persistent) localStorage.removeItem(draftKey());
    input.value = "";
    status.textContent = reply.source === "fallback" ? "Ollama の代わりに記録を表示しました。" : "";
  } catch (error) {
    const messages = {
      OLLAMA_UNAVAILABLE: "Ollama が応答できませんでした。起動状態とモデルを確認してください。",
      CHAT_MODEL_TIMEOUT: "返事に時間がかかりすぎました。同じ文をもう一度送れます。",
      INVALID_CHAT_MODEL_RESPONSE: "ミルナの返事を処理できませんでした。同じ文をもう一度送れます。",
    };
    status.textContent = messages[error.code] ?? (error.message === "409"
      ? "会話を処理中です。少し待ってから、同じ文を送れます。"
      : "返事を受け取れませんでした。もう一度送れます。");
  } finally {
    pending(false);
    input.focus();
  }
});

async function stepWorld(step) {
  pending(true);
  try {
    const { simulatedTo } = await request("step", {step});
    showClock(simulatedTo);
    if (recallDay && recallDay.value !== "0") {
      recallDay.value = "0";
      await loadHistory();
    }
    status.textContent = step === "morning" ? "翌朝まで進みました。" : "一日の終わりまで進みました。";
  } catch (error) {
    status.textContent = error.message === "409" ? "このデモは2日目までです。" : "時刻を進められませんでした。";
  } finally {
    pending(false);
  }
}

advance.addEventListener("click", () => stepWorld("night"));
morning.addEventListener("click", () => stepWorld("morning"));
`;

export const runtimeChatScript = `
const root = "/demo/runtime";
const form = document.querySelector("#ask");
const input = document.querySelector("#question");
const send = document.querySelector("#send");
const chat = document.querySelector("#chat");
const status = document.querySelector("#status");
const clock = document.querySelector("#world-clock");
const advance = document.querySelector("#advance");
const morning = document.querySelector("#morning");
function session(key) {
  const id = localStorage.getItem(key) ?? crypto.randomUUID();
  localStorage.setItem(key, id);
  return id;
}
const deviceId = session("rauna-runtime-device");
const conversationId = session("rauna-runtime-conversation");
const draftKey = "rauna-runtime-draft:" + conversationId;
let cursor = 25200;
function requestId() {
  const time = Date.now().toString(16).padStart(12,"0");
  return time.slice(0,8) + "-" + time.slice(8) + "-7" + crypto.randomUUID().slice(15);
}
async function api(path, body) {
  const response = await fetch(root + path, body === undefined ? {} : {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body)
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.code ?? "通信エラー");
  return data;
}
function busy(value) {
  send.disabled = value; input.disabled = value; advance.disabled = value; morning.disabled = value;
}
function delay(ms) { return new Promise(resolve => setTimeout(resolve, ms)); }
async function history() {
  const data = await api("/chat/history?" + new URLSearchParams({ deviceId, conversationId }));
  chat.replaceChildren();
  for (const message of data.messages) {
    const p = document.createElement("p");
    p.textContent = message.text;
    if (message.direction === "incoming") p.className = "mine";
    chat.append(p);
  }
}
function showWorld(data) {
  cursor = data.simulatedTo;
  const time = new Date((cursor % 86400) * 1000).toISOString().slice(11,19);
  clock.textContent = (Math.floor(cursor / 86400) + 1) + "日目 " + time + (data.caughtUp ? "" : "（処理中）");
}
async function world() { showWorld(await api("")); }
async function sendDraft(draft) {
  busy(true);
  status.textContent = "返事を待っています…";
  try {
    let result = await api("/chat", draft);
    await history();
    while (result.status === "pending" || result.status === "processing") {
      await delay(500);
      result = await api("/chat/result?" + new URLSearchParams({ deviceId, requestId: draft.requestId }));
    }
    if (result.status !== "completed") throw new Error(result.errorCode ?? "会話処理に失敗しました");
    localStorage.removeItem(draftKey);
    input.value = "";
    await history();
    await world();
    const calls = result.reply?.model?.calls ?? [];
    status.textContent = calls.length ? result.reply.model.name + " · " + calls.length + "回 · " +
      (calls.reduce((sum, call) => sum + (call.durationMs ?? 0), 0) / 1000).toFixed(1) + "秒" +
      (result.reply.source === "fallback" ? " · 記録に基づく返答" : "") : "";
  } catch (error) {
    if (["REQUEST_EXPIRED", "REQUEST_CONFLICT", "ERASED"].includes(error.message)) {
      localStorage.removeItem(draftKey);
      status.textContent = error.message + "。必要ならもう一度送信してください。";
    } else status.textContent = error.message + "。送信ボタンで再試行できます。";
  }
  finally { busy(false); }
}
form.addEventListener("submit", event => {
  event.preventDefault();
  const old = localStorage.getItem(draftKey);
  const draft = old ? JSON.parse(old) : { deviceId, conversationId, requestId: requestId(), text: input.value.trim() };
  if (!draft.text) return;
  input.value = draft.text;
  localStorage.setItem(draftKey, JSON.stringify(draft));
  sendDraft(draft);
});
async function move(targetSeconds) {
  busy(true);
  status.textContent = "生活を進めています…";
  try {
    let data = await api("/advance", { targetSeconds });
    showWorld(data);
    while (cursor < targetSeconds) { await delay(200); data = await api(""); showWorld(data); }
    status.textContent = "";
  } catch (error) { status.textContent = error.message; }
  finally { busy(false); }
}
advance.addEventListener("click", () => move(cursor + 480));
morning.addEventListener("click", () => move((Math.floor(cursor / 86400) + 1) * 86400 + 25200));
(async () => {
  try {
    await history();
    await world();
    const draft = localStorage.getItem(draftKey);
    if (draft) { input.value = JSON.parse(draft).text; await sendDraft(JSON.parse(draft)); }
  } catch (error) { status.textContent = error.message; }
})();
`;
