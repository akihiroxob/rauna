// Providers translate this contract to their own structured-output APIs.
// Neither the world simulation nor the conversation rules depend on a model.
export interface StructuredModelRequest {
  system: string;
  schema: object;
  payload: unknown;
  maxTokens: number;
  timeoutMs: number;
}

export interface StructuredModelResult {
  output: unknown;
  inputTokens: number | null;
  outputTokens: number | null;
}

export interface StructuredModel {
  provider: "ollama" | "workers-ai";
  model: string;
  complete(request: StructuredModelRequest): Promise<StructuredModelResult>;
}

export interface ModelCall {
  provider: StructuredModel["provider"];
  model: string;
  phase: "reply" | "understand" | "recall_reply";
  status: "started" | "completed" | "failed";
  durationMs: number | null;
  inputTokens: number | null;
  outputTokens: number | null;
}

export interface ModelCallRecorder {
  start(call: ModelCall): number;
  finish(index: number, call: ModelCall): void;
}

export function tokenCount(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}
