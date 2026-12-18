import { isLastKnown, type BeliefFact, type BeliefState, type FactValue } from "./belief.js";
import type { Body } from "./local-world.js";
import type { WorldTime } from "./time.js";

export interface KnownKind {
  kind: string;
  expectations: readonly { predicate: string; value: FactValue }[];
  confidence: number;
  sourceRef: string;
}

export interface KnownConnection {
  from: string;
  to: string;
  distanceM: number;
  confidence: number;
  sourceRef: string;
  traversable?: boolean;
}

export interface PriorKnowledge {
  knownKinds: readonly KnownKind[];
  knownConnections: readonly KnownConnection[];
  preferences: Readonly<Record<string, number>>;
}

export interface SubjectiveState extends PriorKnowledge {
  at: WorldTime;
  agentId: string;
  facts: readonly (BeliefFact & { freshness: "current" | "last_known" })[];
  ownBody: Partial<Body>;
}

// No actual world parameter: consumers of this DTO cannot accidentally ask for
// an unobserved entity's position, taste or environment.
export function subjectiveState(
  belief: BeliefState, prior: PriorKnowledge, at: WorldTime,
): SubjectiveState {
  const available = belief.facts.filter(fact => fact.observedAt <= at).sort((a, b) => {
    const left = JSON.stringify([a.subjectId, a.predicate]);
    const right = JSON.stringify([b.subjectId, b.predicate]);
    return left < right ? -1 : left > right ? 1 : 0;
  });
  const lastSensedAt = available.reduce((latest, fact) =>
    fact.subjectId === belief.agentId && fact.source === "perception" && fact.confidence >= 0.95 &&
      (fact.predicate.startsWith("body.") || fact.predicate === "location")
      ? Math.max(latest, fact.observedAt) : latest, 0);
  const facts = available.map(fact => ({
    ...fact,
    // An environment observation from a previous perception may no longer be
    // visible (for example, weather after moving away from a window).
    freshness: isLastKnown(fact, at) ||
      (fact.predicate.startsWith("environment.") && fact.observedAt < lastSensedAt)
      ? "last_known" as const : "current" as const,
  }));
  const ownBody: Partial<Body> = {};
  for (const key of ["energy", "fatigue", "hydration", "health"] as const) {
    const sensed = facts.find(fact => fact.subjectId === belief.agentId && fact.predicate === `body.${key}` &&
      fact.source === "perception" && fact.confidence >= 0.95 && fact.freshness === "current");
    if (typeof sensed?.value === "number") ownBody[key] = sensed.value;
  }
  return {
    at, agentId: belief.agentId, facts, ownBody,
    knownKinds: prior.knownKinds,
    knownConnections: prior.knownConnections,
    preferences: prior.preferences,
  };
}
