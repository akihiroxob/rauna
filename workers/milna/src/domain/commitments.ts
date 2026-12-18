import type { Commitment } from "./cognition-state.js";
import type { WorldTime } from "./time.js";

export type CommitmentEvidence =
  | { kind: "arrival" | "observation"; at: WorldTime; locationId: string }
  | { kind: "rest"; startedAt: WorldTime; endedAt: WorldTime; locationId?: string };

export type SettledCommitment = Commitment & { missedReason?: "no_attendance" | "no_rest" | "incomplete_rest" | "no_evidence" };

function completed(commitment: Commitment, evidence: readonly CommitmentEvidence[]): boolean {
  if (commitment.purpose === "sleep") {
    // Sleep can span consecutive rest operations. Only elapsed, recorded rest
    // counts; choosing a rest plan or merely being in the room proves nothing.
    let covered = commitment.startsAt;
    const rests = evidence.filter((event): event is Extract<CommitmentEvidence, { kind: "rest" }> => event.kind === "rest" &&
      (!commitment.locationId || event.locationId === commitment.locationId))
      .sort((a, b) => a.startedAt - b.startedAt);
    for (const rest of rests) {
      if (rest.startedAt > covered) break;
      if (rest.endedAt > covered) covered = rest.endedAt;
    }
    return covered >= commitment.endsAt;
  }
  if (!commitment.locationId) return false;
  return evidence.some(event => event.kind !== "rest" && event.locationId === commitment.locationId &&
    (event.kind === "arrival" ? event.at >= commitment.startsAt && event.at < commitment.endsAt :
      event.at === commitment.startsAt));
}

// Schedule status derives from actual evidence supplied by the execution phases.
// Forecasts are deliberately not accepted here.
export function settleCommitments(
  commitments: readonly SettledCommitment[], at: WorldTime, evidence: readonly CommitmentEvidence[],
): SettledCommitment[] {
  return commitments.map(commitment => {
    if (commitment.status !== "pending" && commitment.status !== "active") return commitment;
    if (at < commitment.startsAt) return commitment;
    if (at < commitment.endsAt) return { ...commitment, status: "active" };
    if (completed(commitment, evidence)) return { ...commitment, status: "completed" };
    const partialRest = evidence.some(event => event.kind === "rest" &&
      event.endedAt > commitment.startsAt && event.startedAt < commitment.endsAt &&
      (!commitment.locationId || event.locationId === commitment.locationId));
    return { ...commitment, status: "missed",
      missedReason: commitment.purpose === "sleep" ? partialRest ? "incomplete_rest" : "no_rest" :
        commitment.locationId ? "no_attendance" : "no_evidence" };
  });
}
