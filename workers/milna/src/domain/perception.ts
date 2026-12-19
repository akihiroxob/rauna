import { updateBelief, type BeliefState, type FactValue, type ObservationInput } from "./belief.js";
import { canSeeEntity, entityExists, parentOf, spaceOf, type LocalWorld } from "./local-world.js";
import type { OperationEvent } from "./operation-execution.js";
import type { WorldPhysics } from "./world-physics.js";

type Completed = Extract<OperationEvent, { status: "completed" }>;

// A last-seen position is disproved only when its specific parent can be inspected.
// For a closed or unseen container we have learned nothing about its contents.
function canInspectLocation(world: LocalWorld, actorId: string, location: string): boolean {
  const [predicate, parent] = location.split(":");
  if (predicate === "space") return parent === spaceOf(world, actorId);
  if (!canSeeEntity(world, actorId, parent)) return false;
  return predicate !== "inside" || world.components.container[parent]?.isOpen === true;
}

function linkedTo(operation: Completed | undefined, subject: string, predicate: string): boolean {
  if (!operation) return false;
  const action = operation.operation;
  switch (action.kind) {
    case "move":
      return subject === action.actorId && predicate === "location" ||
        subject === action.destinationId && predicate.startsWith("environment.");
    case "grasp":
    case "place":
      return subject === action.targetId && predicate === "location";
    case "observe":
      return subject === action.targetId;
    case "consume":
      return subject === action.actorId && predicate.startsWith("body.") ||
        subject === action.targetId && (predicate === "existence" || predicate === "location");
    case "rest":
      return subject === action.actorId && predicate.startsWith("body.");
    default:
      return false;
  }
}

export interface PerceptionOptions {
  asleep?: boolean;
  completion?: OperationEvent;
}

// This is the cognitive boundary that reads actual state. Belief and the
// subjective DTO use only the observations produced here.
export function perceive(world: WorldPhysics, belief: BeliefState, options: PerceptionOptions = {}): BeliefState {
  const actorId = belief.agentId;
  const local = world.local;
  if (!entityExists(local, actorId)) return belief;
  const spaceId = spaceOf(local, actorId);
  const event = options.completion;
  const completed = event?.status === "completed" && event.operation.actorId === actorId && event.at === world.at
    ? event : undefined;
  const removedTarget = completed?.fact?.kind === "consumed" &&
    completed.changes.some(change => change.kind === "remove" && change.entityId === completed.fact?.targetId)
    ? completed.fact.targetId : undefined;
  const observations: ObservationInput[] = [];
  function add(subjectId: string, predicate: string, value: FactValue, details: {
    linked?: boolean;
    label?: string;
    sourceRef?: string;
    confidence?: number;
  } = {}) {
    const linked = completed && (details.linked || linkedTo(completed, subjectId, predicate));
    observations.push({
      observation: {
        subjectId, predicate, value, observedAt: world.at, source: "perception",
        confidence: details.confidence ?? 0.95, locationId: spaceId,
        ...(details.sourceRef ? { sourceRef: details.sourceRef } : {}),
      },
      ...(details.label ? { subjectLabel: details.label } : {}),
      ...(linked ? { causeOperationId: completed.id } : {}),
    });
  }

  const body = local.components.body[actorId];
  if (body) {
    for (const [name, value] of Object.entries(body)) add(actorId, `body.${name}`, value);
  }

  if (!options.asleep) {
    const visible = new Set<string>();
    for (const entity of Object.keys(local.entities).sort().map(id => local.entities[id])) {
      if (!canSeeEntity(local, actorId, entity.id)) continue;
      const id = entity.id;
      const details = { label: entity.label };
      visible.add(id);
      add(id, "existence", true, details);
      if (entity.label !== undefined) add(id, "label", entity.label, details);
      add(id, "kind", entity.kind, details);
      const parent = parentOf(local, id);
      if (parent) {
        const predicate = parent.predicate === "locatedIn" ? "space" : parent.predicate;
        add(id, "location", `${predicate}:${parent.object}`, details);
      }
      const appearance = local.components.appearance[id];
      if (appearance) {
        add(id, "appearance.color", appearance.color, details);
        add(id, "appearance.shape", appearance.shape, details);
        add(id, "appearance.pattern", appearance.pattern, details);
      }
      const container = local.components.container[id];
      if (container) add(id, "container.isOpen", container.isOpen, details);
      add(id, "surface.present", Object.hasOwn(local.components.surface, id), details);
    }
    for (const fact of [...belief.facts].sort((a, b) => a.subjectId < b.subjectId ? -1 : a.subjectId > b.subjectId ? 1 : 0)) {
      if (fact.predicate !== "location" || typeof fact.value !== "string" ||
          visible.has(fact.subjectId) || fact.subjectId === removedTarget) continue;
      if (canInspectLocation(local, actorId, fact.value)) add(fact.subjectId, "location", null);
    }
    const space = local.spaces[spaceId];
    const environment = local.environments[spaceId];
    add(spaceId, "environment.temperature", environment.temperatureC);
    add(spaceId, "environment.wetness", environment.wetness);
    if (space.outdoors || space.hasWindow) add(world.region.regionId, "environment.weather", world.region.weather);
  }

  // Properties that cannot be obtained by looking are revealed only by an actual
  // completed operation. Never copy Nutrition or another person's Body as a whole.
  if (completed?.fact?.kind === "grasped") {
    const { targetId, physical } = completed.fact;
    add(targetId, "physical.movable", physical.movable, { linked: true });
    add(targetId, "physical.massG", physical.massG, { linked: true });
    if (Number.isFinite(physical.volumeCm3) && physical.volumeCm3 >= 0) {
      add(targetId, "physical.volumeCm3", physical.volumeCm3, { linked: true });
    }
  }
  if (completed?.fact?.kind === "consumed") {
    const { targetId, taste } = completed.fact;
    add(targetId, "nutrition.taste", taste, { linked: true });
    if (removedTarget) {
      add(targetId, "existence", false, { linked: true });
      add(targetId, "location", null, { linked: true });
    }
  }
  if (completed?.fact?.kind === "read") {
    add(completed.fact.targetId, "information.read", true, { linked: true });
    for (const claim of completed.fact.claims) {
      add(claim.subjectId, claim.predicate, claim.value, {
        sourceRef: completed.fact.knowledgeSourceId, confidence: 0.9, linked: true,
      });
    }
  }
  return updateBelief(belief, observations);
}
