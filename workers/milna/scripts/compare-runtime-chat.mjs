// Use only a fresh synthetic world. The local benchmark never opens a user's
// persistent demo database. --url targets a separately started test Worker.
import { randomUUID } from "node:crypto";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";

const urlIndex = process.argv.indexOf("--url");
const url = urlIndex >= 0 ? process.argv[urlIndex + 1] : undefined;
const quick = process.argv.includes("--quick");
const model = process.env.MILNA_BENCHMARK_MODEL ?? "qwen3:4b";
const start = 25200;
const scenarios = [
  { name: "greeting", text: "こんにちは！", at: start },
  { name: "before_breakfast", text: "朝なに食べた？", at: start },
  { name: "after_breakfast", text: "朝なに食べた？", at: start + 480 },
  { name: "follow_up", text: "どんな味だった？", at: start + 480 },
  { name: "testimony", text: "わたしの好きな食べ物は桃だよ", at: start + 480 },
  { name: "memory_recall", text: "わたしの好きな食べ物は何だっけ？", at: start + 480 },
  { name: "unknown_past", text: "一昨日なに食べた？", at: start + 480 },
  { name: "multiple_questions", text: "何してた？ 好きな食べ物も教えて！", at: start + 480 },
];
const selected = process.argv.includes("--older") ? [{ name: "older_memory", text: "一昨日なに食べた？", at: start + 2 * 86400 + 480 }] : quick ? scenarios.filter(item => ["greeting", "after_breakfast", "testimony", "memory_recall"].includes(item.name)) : scenarios;

function uuid7() {
  const time = Date.now().toString(16).padStart(12, "0");
  return time.slice(0, 8) + "-" + time.slice(8) + "-7" + randomUUID().slice(15);
}

async function benchmark(strategy) {
  const deviceId = randomUUID();
  const conversationId = randomUUID();
  const mf = url ? null : new Miniflare(convertV4MiniflareOptions({
    modules: true, name: "rauna-runtime-model-benchmark", scriptPath: ".build/worker.mjs", compatibilityDate: "2026-01-01",
    durableObjects: { WORLDS: { className: "MilnaWorld", useSQLite: true }, RUNTIME: { className: "MilnaRuntime", useSQLite: true } },
    bindings: { LOCAL_DEMO: "1", MILNA_OLLAMA_MODEL: model, MILNA_CONVERSATION_STRATEGY: strategy },
  }));
  const call = async (path, body) => {
    const target = (url ?? "http://localhost") + "/demo/runtime" + path;
    const options = body === undefined ? {} : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) };
    const response = mf ? await mf.dispatchFetch(target, options) : await fetch(target, options);
    if (!response.ok) throw new Error(`${response.status} ${await response.text()}`);
    return response.json();
  };
  try {
    for (const scenario of selected) {
      const requestId = uuid7();
      const began = performance.now();
      let result = await call("/chat", { deviceId, conversationId, requestId, text: scenario.text, targetSeconds: scenario.at });
      const query = new URLSearchParams({ deviceId, requestId });
      for (let i = 0; i < 1200 && result.status !== "completed" && result.status !== "failed"; i++) {
        await new Promise(resolve => setTimeout(resolve, 100));
        result = await call("/chat/result?" + query);
      }
      const reply = result.reply;
      const calls = reply?.model?.calls ?? [];
      const total = key => calls.some(call => call[key] === null) ? null : calls.reduce((sum, call) => sum + call[key], 0);
      console.log(JSON.stringify({ strategy, scenario: scenario.name, question: scenario.text, status: result.status,
        reply: reply?.text, source: reply?.source, reason: reply?.fallbackReason, model: reply?.model?.name,
        calls: calls.length, inputTokens: total("inputTokens"), outputTokens: total("outputTokens"),
        inferenceMs: total("durationMs"), elapsedMs: Math.round(performance.now() - began),
        phases: calls.map(call => [call.phase, call.status]) }));
    }
  } finally { await mf?.dispose(); }
}

for (const strategy of url ? ["remote"] : process.argv.includes("--auto-only") ? ["auto"] : ["auto", "two-stage"]) await benchmark(strategy);
