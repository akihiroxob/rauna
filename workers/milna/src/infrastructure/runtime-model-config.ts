import { scriptedRuntimeConversation } from "../application/runtime-conversation.js";
import type { StructuredModel } from "../application/structured-model.js";
import { modelRuntimeConversation } from "../application/runtime-model.js";
import { ollamaStructured, workersAiStructured, type WorkersAiBinding } from "./structured-model.js";

export interface RuntimeModelEnv {
  LOCAL_DEMO?: string;
  MILNA_OLLAMA_MODEL?: string;
  MILNA_WORKERS_AI_MODEL?: string;
  MILNA_CONVERSATION_STRATEGY?: string;
  // ISO 8601 time. Device worlds created earlier are erased once.
  MILNA_RESET_BEFORE?: string;
  AI?: WorkersAiBinding;
}

export function runtimeModelName(env: RuntimeModelEnv): string | undefined {
  return env.LOCAL_DEMO === "1" && env.MILNA_OLLAMA_MODEL ? env.MILNA_OLLAMA_MODEL :
    env.AI && env.MILNA_WORKERS_AI_MODEL ? env.MILNA_WORKERS_AI_MODEL : undefined;
}

export function runtimeModel(env: RuntimeModelEnv): StructuredModel | undefined {
  if (env.LOCAL_DEMO === "1" && env.MILNA_OLLAMA_MODEL) return ollamaStructured(env.MILNA_OLLAMA_MODEL, fetch, 16384);
  if (env.AI && env.MILNA_WORKERS_AI_MODEL) return workersAiStructured(env.AI, env.MILNA_WORKERS_AI_MODEL);
  return;
}

export function runtimeConversationAdapter(env: RuntimeModelEnv) {
  const strategy = env.MILNA_CONVERSATION_STRATEGY === "two-stage" ? "two-stage" : "auto";
  const model = runtimeModel(env);
  return model ? modelRuntimeConversation(model, strategy) : scriptedRuntimeConversation;
}
