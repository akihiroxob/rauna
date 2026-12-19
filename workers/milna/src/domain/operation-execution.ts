import type { Climate, WeatherSource } from "./global-world.js";
import {
  applyWorldChanges, completionEffect, duration, validateActual,
  type CompletionFact, type FailureReason, type Operation, type WorldChange,
} from "./operations.js";
import { worldTime, type WorldTime } from "./time.js";
import { advanceWorldPhysics, type WorldPhysics } from "./world-physics.js";
import type { Motion } from "./world-laws.js";

export interface RunningOperation {
  id: string;
  operation: Operation;
  startedAt: WorldTime;
  endsAt: WorldTime;
}

export type OperationEvent = { id: string; operation: Operation; at: WorldTime } & (
  | { status: "started" }
  | { status: "completed"; changes: readonly WorldChange[]; fact?: CompletionFact }
  | { status: "failed"; reason: FailureReason }
);

export interface ExecutionState extends WorldPhysics {
  running: RunningOperation | null;
  operationHistory: readonly OperationEvent[];
}

export function beginExecution(world: WorldPhysics): ExecutionState {
  return { ...world, running: null, operationHistory: [] };
}

export function startOperation(state: ExecutionState, id: string, input: Operation): ExecutionState {
  // The Runtime owns ID allocation. A settled operation cannot be started again.
  if (state.running || state.operationHistory.some(event => event.id === id)) return state;
  const operation = { ...input };
  const event = { id, operation, at: state.at };
  const failure = validateActual(state.local, operation);
  const endsAt = failure ? NaN : state.at + duration(state.local, operation);
  if (failure || !Number.isSafeInteger(endsAt) || endsAt <= state.at) {
    return {
      ...state, operationHistory: [...state.operationHistory, { ...event, status: "failed", reason: failure ?? "invalid" }],
    };
  }
  return {
    ...state, running: { id, operation, startedAt: state.at, endsAt: worldTime(endsAt) },
    operationHistory: [...state.operationHistory, { ...event, status: "started" }],
  };
}

function failRunning(state: ExecutionState, running: RunningOperation, reason: FailureReason): ExecutionState {
  return {
    ...state, running: null, operationHistory: [...state.operationHistory, {
      id: running.id, operation: running.operation, at: state.at, status: "failed", reason,
    }],
  };
}

export function interruptOperation(state: ExecutionState): ExecutionState {
  return state.running ? failRunning(state, state.running, "interrupted") : state;
}

function finishOperation(state: ExecutionState, running: RunningOperation): ExecutionState {
  const failure = validateActual(state.local, running.operation);
  if (failure) return failRunning(state, running, failure);
  const result = completionEffect(state.local, running.operation);
  return {
    ...state,
    local: applyWorldChanges(state.local, result.changes),
    running: null,
    operationHistory: [...state.operationHistory, {
      id: running.id, operation: running.operation, at: state.at, status: "completed", ...result,
    }],
  };
}

// Advance only to the earlier of the requested time and the active operation's
// completion. The Runtime can then process observations, decisions and new starts.
export function advanceExecution(
  state: ExecutionState, target: WorldTime, climate: Climate, source: WeatherSource,
): ExecutionState {
  if (target < state.at) return state;
  const running = state.running;
  const end = running ? worldTime(Math.min(target, running.endsAt)) : target;
  if (end < state.at) throw new Error("Operation completion precedes world cursor");
  const motions: Record<string, Motion> = {};
  if (running?.operation.kind === "move" || running?.operation.kind === "rest") {
    motions[running.operation.actorId] = running.operation.kind;
  }
  const settled = { ...state, ...advanceWorldPhysics(state, end, climate, source, motions) };
  if (running && end === running.endsAt) return finishOperation(settled, running);
  return settled;
}
