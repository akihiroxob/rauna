import type { Goal, Personality } from "./cognition-state.js";
import type { OperationEvent, RunningOperation } from "./operation-execution.js";
import type { Operation } from "./operations.js";
import type { Decision, ExpectedOutcome } from "./planner.js";
import type { WorldTime } from "./time.js";

export interface Intention {
  id: string;
  goal: Goal | null;
  plan: readonly Operation[];
  currentStep: number;
  startedAt: WorldTime;
  stepStartedAt: WorldTime | null;
  stepEndsAt: WorldTime | null;
  status: "running" | "suspended" | "completed" | "failed";
  expectedOutcome: ExpectedOutcome | null;
  stepExpectedOutcome?: ExpectedOutcome | null;
  selection: "complete" | "partial" | "wait";
}

export function createIntention(id: string, at: WorldTime, decision: Decision): Intention {
  return {
    id, goal: decision.selected.goal, plan: decision.selected.plan.map(op => ({ ...op })),
    currentStep: 0, startedAt: at, stepStartedAt: null, stepEndsAt: null, status: "running",
    expectedOutcome: decision.selected.expectedOutcome, stepExpectedOutcome: null, selection: decision.selected.status,
  };
}

export function stepId(intention: Intention): string {
  return `${intention.id}:${intention.currentStep}`;
}

export function markStepStarted(intention: Intention, running: RunningOperation, expected: ExpectedOutcome | null = null): Intention {
  if (intention.status !== "running" || running.id !== stepId(intention) || intention.stepStartedAt !== null) return intention;
  return { ...intention, stepStartedAt: running.startedAt, stepEndsAt: running.endsAt, stepExpectedOutcome: expected };
}

export function settleStep(intention: Intention, event: OperationEvent): Intention {
  if (intention.status !== "running" || event.id !== stepId(intention) || event.status === "started") return intention;
  if (event.status === "failed") {
    return { ...intention, status: "failed", stepStartedAt: null, stepEndsAt: null, stepExpectedOutcome: null };
  }
  const currentStep = intention.currentStep + 1;
  return { ...intention, currentStep, stepStartedAt: null, stepEndsAt: null, stepExpectedOutcome: null,
    status: currentStep === intention.plan.length ? "completed" : "running" };
}

export type ReplanTrigger = "unchanged" | "invalid_step" | "schedule" | "urgent" | "related_event" | "improvement";

export function shouldReplan(
  intention: Intention | null, trigger: ReplanTrigger, personality: Personality, improvement = 0,
): boolean {
  if (!intention || intention.status !== "running") return true;
  if (trigger === "unchanged") return false;
  if (trigger === "improvement") return improvement >= 0.02 + 0.08 * personality.persistence;
  return true;
}
