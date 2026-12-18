import {
  entityExists, parentOf, removeEntity, spaceOf, spatialChildren, withRelations,
  type Body, type KnowledgeClaim, type LocalWorld, type Nutrition, type SpatialRelation,
} from "./local-world.js";
import { clamp } from "./world-laws.js";

export type Operation =
  | { kind: "move"; actorId: string; destinationId: string }
  | { kind: "grasp"; actorId: string; targetId: string }
  | { kind: "place"; actorId: string; targetId: string; destinationId: string; relation: "on" | "inside" }
  | { kind: "consume"; actorId: string; targetId: string; amount: number }
  | { kind: "observe" | "read"; actorId: string; targetId: string }
  | { kind: "rest" | "wait"; actorId: string; durationSec: number };

export type FailureReason = "missing" | "not_reachable" | "blocked" | "not_movable" |
  "over_capacity" | "not_held" | "not_edible" | "insufficient" | "invalid" | "interrupted";

export type WorldChange =
  | { kind: "relation"; relation: SpatialRelation }
  | { kind: "body"; entityId: string; body: Body }
  | { kind: "nutrition"; entityId: string; nutrition: Nutrition }
  | { kind: "remove"; entityId: string };

// The perception phase will translate these completion facts into observations.
// Taste is included only for a successful consumption, before the entity can disappear.
export type CompletionFact =
  | { kind: "consumed"; targetId: string; amount: number; taste: string }
  | { kind: "read"; targetId: string; knowledgeSourceId: string; claims: readonly KnowledgeClaim[] };

function path(world: LocalWorld, id: string): SpatialRelation[] {
  const result: SpatialRelation[] = [];
  let parent = parentOf(world, id);
  while (parent) {
    result.push(parent);
    if (parent.predicate === "locatedIn") break;
    parent = parentOf(world, parent.object);
  }
  return result;
}

export function canSeeEntity(world: LocalWorld, actorId: string, targetId: string): boolean {
  if (!entityExists(world, actorId) || !entityExists(world, targetId)) return false;
  if (spaceOf(world, actorId) !== spaceOf(world, targetId)) return false;
  return path(world, targetId).every(relation =>
    relation.predicate !== "inside" || world.components.container[relation.object]?.isOpen === true);
}

function isHeld(world: LocalWorld, actorId: string, targetId: string): boolean {
  const parent = parentOf(world, targetId);
  return parent?.predicate === "heldBy" && parent.object === actorId;
}

function mass(world: LocalWorld, id: string): number {
  const own = world.components.physical[id]?.massG;
  if (own === undefined || !Number.isFinite(own) || own < 0) return NaN;
  return own + spatialChildren(world, id).reduce((sum, child) => sum + mass(world, child.subject), 0);
}

function volume(world: LocalWorld, id: string): number {
  const own = world.components.physical[id]?.volumeCm3;
  return own !== undefined && Number.isFinite(own) && own >= 0 ? own : NaN;
}

function withLoad(
  world: LocalWorld, parentId: string, predicate: SpatialRelation["predicate"], targetId: string,
  measure: (world: LocalWorld, id: string) => number,
): number {
  return measure(world, targetId) + spatialChildren(world, parentId)
    .filter(child => child.predicate === predicate && child.subject !== targetId)
    .reduce((sum, child) => sum + measure(world, child.subject), 0);
}

function connection(world: LocalWorld, actorId: string, destinationId: string) {
  const from = spaceOf(world, actorId);
  return world.connections.find(edge => edge.from === from && edge.to === destinationId);
}

function positive(value: number): boolean {
  return Number.isFinite(value) && value > 0;
}

function withinUnit(value: number): boolean {
  return Number.isFinite(value) && value >= 0 && value <= 1;
}

function checkLoad(load: number, limit: number): FailureReason | undefined {
  if (!Number.isFinite(load) || !positive(limit)) return "invalid";
  return load > limit ? "over_capacity" : undefined;
}

// Validate against actual state only at execution time. Planner must use Belief instead.
export function validateActual(world: LocalWorld, operation: Operation): FailureReason | undefined {
  const { actorId } = operation;
  if (!entityExists(world, actorId)) return "missing";
  const { components } = world;
  switch (operation.kind) {
    case "move": {
      const speed = components.mobility[actorId]?.speedMps;
      if (!components.body[actorId] || speed === undefined || !positive(speed)) return "invalid";
      if (!Object.hasOwn(world.spaces, operation.destinationId)) return "not_reachable";
      const edge = connection(world, actorId, operation.destinationId);
      if (!edge || !edge.traversable) return "blocked";
      return positive(edge.distanceM) ? undefined : "invalid";
    }
    case "grasp": {
      const { targetId } = operation;
      if (!canSeeEntity(world, actorId, targetId)) return "not_reachable";
      if (targetId === actorId || path(world, actorId).some(relation => relation.object === targetId)) return "invalid";
      if (!components.physical[targetId]?.movable) return "not_movable";
      if (parentOf(world, targetId)?.predicate === "heldBy") return "blocked";
      const hand = components.manipulator[actorId];
      if (!hand || !Number.isSafeInteger(hand.capacityCount) || hand.capacityCount < 0) return "invalid";
      const count = spatialChildren(world, actorId).filter(child => child.predicate === "heldBy").length;
      if (count >= hand.capacityCount) return "over_capacity";
      return checkLoad(withLoad(world, actorId, "heldBy", targetId, mass), hand.maxLoadG);
    }
    case "place": {
      const { targetId, destinationId, relation } = operation;
      if (!entityExists(world, targetId)) return "missing";
      if (!isHeld(world, actorId, targetId)) return "not_held";
      if (!canSeeEntity(world, actorId, destinationId)) return "not_reachable";
      if (targetId === destinationId || path(world, destinationId).some(parent => parent.object === targetId)) return "invalid";
      if (relation === "on") {
        const surface = components.surface[destinationId];
        return surface ? checkLoad(withLoad(world, destinationId, "on", targetId, mass), surface.maxLoadG) : "invalid";
      }
      if (relation !== "inside") return "invalid";
      const container = components.container[destinationId];
      if (!container?.isOpen) return "blocked";
      return checkLoad(withLoad(world, destinationId, "inside", targetId, volume), container.capacityCm3);
    }
    case "consume": {
      const { targetId, amount } = operation;
      if (!positive(amount)) return "invalid";
      if (!entityExists(world, targetId)) return "missing";
      if (!isHeld(world, actorId, targetId)) return "not_held";
      const nutrition = components.nutrition[targetId];
      if (!components.body[actorId] || !nutrition) return "invalid";
      if (!nutrition.edible) return "not_edible";
      if (!Number.isFinite(nutrition.servings) || nutrition.servings < 0 ||
          !withinUnit(nutrition.energyGain) || !withinUnit(nutrition.hydrationGain ?? 0)) return "invalid";
      if (amount > nutrition.servings) return "insufficient";
      // A final serving cannot leave children without a spatial parent.
      if (amount === nutrition.servings && spatialChildren(world, targetId).length > 0) return "blocked";
      return undefined;
    }
    case "observe":
      return operation.targetId === spaceOf(world, actorId) || canSeeEntity(world, actorId, operation.targetId)
        ? undefined : "not_reachable";
    case "read": {
      const { targetId } = operation;
      if (!canSeeEntity(world, actorId, targetId)) return "not_reachable";
      const information = components.information[targetId];
      if (!information || !Object.hasOwn(world.knowledgeSources, information.knowledgeSourceId)) return "invalid";
      const source = world.knowledgeSources[information.knowledgeSourceId];
      return isHeld(world, actorId, targetId) || source.public ? undefined : "not_held";
    }
    case "rest":
      if (!components.body[actorId] || world.spaces[spaceOf(world, actorId)].safeToRest === false) return "blocked";
      return validDuration(operation.durationSec, 1800);
    case "wait":
      return validDuration(operation.durationSec, 60);
    default:
      return "invalid";
  }
}

function validDuration(duration: number, max: number): FailureReason | undefined {
  return Number.isSafeInteger(duration) && duration >= 1 && duration <= max ? undefined : "invalid";
}

// Called after validation, with the same world used to validate the start.
export function duration(world: LocalWorld, operation: Operation): number {
  switch (operation.kind) {
    case "move":
      return Math.max(1, Math.ceil(connection(world, operation.actorId, operation.destinationId)!.distanceM /
        world.components.mobility[operation.actorId].speedMps));
    case "grasp": return 1;
    case "place": return 2;
    case "consume": return Math.max(1, Math.ceil(180 * operation.amount));
    case "observe": return 5;
    case "read": return 300;
    case "rest":
    case "wait": return operation.durationSec;
  }
}

function relation(subject: string, predicate: SpatialRelation["predicate"], object: string): WorldChange {
  return { kind: "relation", relation: { group: "spatial", subject, predicate, object } };
}

// Construct completion changes only after a fresh validation at the end time.
export function completionEffect(world: LocalWorld, operation: Operation): {
  changes: WorldChange[];
  fact?: CompletionFact;
} {
  switch (operation.kind) {
    case "move":
      return { changes: [relation(operation.actorId, "locatedIn", operation.destinationId)] };
    case "grasp":
      return { changes: [relation(operation.targetId, "heldBy", operation.actorId)] };
    case "place":
      return { changes: [relation(operation.targetId, operation.relation, operation.destinationId)] };
    case "consume": {
      const { actorId, targetId, amount } = operation;
      const nutrition = world.components.nutrition[targetId];
      const body = world.components.body[actorId];
      const remaining = nutrition.servings - amount;
      return {
        changes: [
          { kind: "body", entityId: actorId, body: {
            ...body,
            energy: clamp(body.energy + nutrition.energyGain * amount),
            hydration: clamp(body.hydration + (nutrition.hydrationGain ?? 0) * amount),
          } },
          remaining === 0
            ? { kind: "remove", entityId: targetId }
            : { kind: "nutrition", entityId: targetId, nutrition: { ...nutrition, servings: remaining } },
        ],
        fact: { kind: "consumed", targetId, amount, taste: nutrition.taste },
      };
    }
    case "read": {
      const knowledgeSourceId = world.components.information[operation.targetId].knowledgeSourceId;
      return { changes: [], fact: {
        kind: "read", targetId: operation.targetId,
        knowledgeSourceId,
        claims: world.knowledgeSources[knowledgeSourceId].claims.map(claim => ({ ...claim })),
      } };
    }
    default:
      return { changes: [] };
  }
}

export function applyWorldChanges(world: LocalWorld, changes: readonly WorldChange[]): LocalWorld {
  for (const change of changes) {
    switch (change.kind) {
      case "relation":
        world = withRelations(world, [
          ...world.relations.filter(relation => relation.group !== "spatial" || relation.subject !== change.relation.subject),
          change.relation,
        ]);
        break;
      case "body":
        world = { ...world, components: {
          ...world.components, body: { ...world.components.body, [change.entityId]: change.body },
        } };
        break;
      case "nutrition":
        world = { ...world, components: {
          ...world.components, nutrition: { ...world.components.nutrition, [change.entityId]: change.nutrition },
        } };
        break;
      case "remove":
        world = removeEntity(world, change.entityId);
        break;
    }
  }
  return world;
}
