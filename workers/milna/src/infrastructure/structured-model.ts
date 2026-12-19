import { tokenCount, type StructuredModel, type StructuredModelResult } from "../application/structured-model.js";

const ollamaEndpoint = "http://127.0.0.1:11434/api/chat";

export function ollamaStructured(model: string, request: typeof fetch = fetch, contextWindow?: number): StructuredModel {
  return {
    provider: "ollama", model,
    async complete(input) {
      const signal = AbortSignal.timeout(input.timeoutMs);
      const response = await request(ollamaEndpoint, {
        method: "POST", headers: { "Content-Type": "application/json" }, redirect: "manual",
        signal,
        body: JSON.stringify({
          model, stream: false, think: false, format: input.schema,
          options: { temperature: .1, num_predict: input.maxTokens, ...(contextWindow ? { num_ctx: contextWindow } : {}) },
          messages: [{ role: "system", content: input.system }, { role: "user", content: JSON.stringify(input.payload) }],
        }),
      });
      if (!response.ok) throw new Error("MODEL_UNAVAILABLE");
      let result: { message?: { content?: unknown }; prompt_eval_count?: unknown; eval_count?: unknown };
      try { result = await response.json(); }
      catch (error) {
        if (signal.aborted) throw error;
        return { output: null, inputTokens: null, outputTokens: null };
      }
      if (typeof result.message?.content !== "string") throw new Error("INVALID_MODEL_RESPONSE");
      let output: unknown;
      try { output = JSON.parse(result.message.content); } catch { output = null; }
      return { output, inputTokens: tokenCount(result.prompt_eval_count), outputTokens: tokenCount(result.eval_count) };
    },
  };
}

// The binding is optional in offline Mac development. The configured model
// must support the Chat Completions structured-output contract.
export interface WorkersAiBinding {
  run(model: string, input: Record<string, unknown>): Promise<unknown>;
}

export function workersAiStructured(ai: WorkersAiBinding, model: string): StructuredModel {
  return {
    provider: "workers-ai", model,
    async complete(input) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const raw = await Promise.race([
          ai.run(model, {
            messages: [{ role: "system", content: input.system }, { role: "user", content: JSON.stringify(input.payload) }],
            stream: false, temperature: .1, max_completion_tokens: input.maxTokens,
            chat_template_kwargs: { enable_thinking: false },
            response_format: { type: "json_schema", json_schema: { name: "milna_turn", strict: true, schema: input.schema } },
          }),
          new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("MODEL_TIMEOUT")), input.timeoutMs); }),
        ]);
        return decodeWorkersAi(raw);
      } finally { if (timer !== undefined) clearTimeout(timer); }
    },
  };
}

function decodeWorkersAi(raw: unknown): StructuredModelResult {
  const value = raw as { choices?: { message?: { content?: unknown } }[]; response?: unknown;
    usage?: { prompt_tokens?: unknown; completion_tokens?: unknown } } | null;
  const content = value?.choices?.[0]?.message?.content ?? value?.response;
  let output = content;
  if (typeof content === "string") {
    try { output = JSON.parse(content); } catch { output = null; }
  }
  return { output, inputTokens: tokenCount(value?.usage?.prompt_tokens), outputTokens: tokenCount(value?.usage?.completion_tokens) };
}
