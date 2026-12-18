export interface Space {
  id: string;
  outdoors: boolean;
  hasWindow: boolean;
  safeToRest?: boolean;
}

export interface Entity {
  id: string;
  kind: string;
  exists: boolean;
  label?: string;
}

export interface Body {
  energy: number;
  fatigue: number;
  hydration: number;
  health: number;
}

export interface Nutrition {
  servings: number;
  energyGain: number;
  hydrationGain?: number;
  taste: string;
  edible: boolean;
}

export interface Environment {
  temperatureC: number;
  wetness: number;
}

export interface Biological {
  growth: number;
  hydration: number;
  alive: boolean;
}

export interface KnowledgeClaim {
  basic?: boolean;
  subjectId: string;
  predicate: string;
  value: string | number | boolean | null;
}

export type SpatialRelation = {
  group: "spatial";
  subject: string;
  predicate: "locatedIn" | "inside" | "on" | "heldBy";
  object: string;
};

export type Relation = SpatialRelation | {
  group: "structural";
  subject: string;
  predicate: "attachedTo" | "partOf";
  object: string;
} | {
  group: "social";
  subject: string;
  predicate: "ownedBy";
  object: string;
};

export interface LocalWorld {
  spaces: Readonly<Record<string, Space>>;
  connections: readonly { from: string; to: string; distanceM: number; traversable: boolean }[];
  entities: Readonly<Record<string, Entity>>;
  relations: readonly Relation[];
  environments: Readonly<Record<string, Environment>>;
  knowledgeSources: Readonly<Record<string, {
    public: boolean;
    claims: readonly KnowledgeClaim[];
  }>>;
  components: {
    physical: Readonly<Record<string, { massG: number; volumeCm3: number; movable: boolean }>>;
    appearance: Readonly<Record<string, { color: string; shape: string; pattern: string | null }>>;
    surface: Readonly<Record<string, { areaCm2: number; maxLoadG: number }>>;
    mobility: Readonly<Record<string, { speedMps: number }>>;
    manipulator: Readonly<Record<string, { capacityCount: number; maxLoadG: number }>>;
    container: Readonly<Record<string, { capacityCm3: number; isOpen: boolean }>>;
    information: Readonly<Record<string, { knowledgeSourceId: string }>>;
    body: Readonly<Record<string, Body>>;
    nutrition: Readonly<Record<string, Nutrition>>;
    thermal: Readonly<Record<string, { temperatureC: number }>>;
    biological: Readonly<Record<string, Biological>>;
  };
}

// Only the spatial relations form a tree of positions rooted in spaces.
function spatialParents(relations: readonly Relation[]): Map<string, SpatialRelation> {
  const parents = new Map<string, SpatialRelation>();
  for (const relation of relations) {
    if (relation.group !== "spatial") continue;
    if (parents.has(relation.subject)) throw new Error("Multiple spatial parents");
    parents.set(relation.subject, relation);
  }
  return parents;
}

function traceSpace(parents: ReadonlyMap<string, SpatialRelation>, entityId: string): string {
  const seen = new Set<string>();
  let current = entityId;
  while (!seen.has(current)) {
    seen.add(current);
    const parent = parents.get(current);
    if (!parent) throw new Error("Entity has no spatial parent");
    if (parent.predicate === "locatedIn") return parent.object;
    current = parent.object;
  }
  throw new Error("Spatial relation cycle");
}

export function spaceOf(world: LocalWorld, entityId: string): string {
  return traceSpace(spatialParents(world.relations), entityId);
}

export function parentOf(world: LocalWorld, entityId: string): SpatialRelation | undefined {
  return world.relations.find((relation): relation is SpatialRelation =>
    relation.group === "spatial" && relation.subject === entityId);
}

export function spatialPath(world: LocalWorld, entityId: string): SpatialRelation[] {
  const result: SpatialRelation[] = [];
  let parent = parentOf(world, entityId);
  while (parent) {
    result.push(parent);
    if (parent.predicate === "locatedIn") break;
    parent = parentOf(world, parent.object);
  }
  return result;
}

// Shared visibility rule for observation and operation validation. Never grants
// visibility through a closed container or into an adjacent space.
export function canSeeEntity(world: LocalWorld, actorId: string, targetId: string): boolean {
  if (!entityExists(world, actorId) || !entityExists(world, targetId)) return false;
  if (actorId === targetId) return true;
  if (spaceOf(world, actorId) !== spaceOf(world, targetId)) return false;
  return spatialPath(world, targetId).every(relation =>
    relation.predicate !== "inside" || world.components.container[relation.object]?.isOpen === true);
}

export function spatialChildren(world: LocalWorld, entityId: string): SpatialRelation[] {
  return world.relations.filter((relation): relation is SpatialRelation =>
    relation.group === "spatial" && relation.object === entityId);
}

export function entityExists(world: LocalWorld, entityId: string): boolean {
  return Object.hasOwn(world.entities, entityId) && world.entities[entityId].exists;
}

export function removeEntity(world: LocalWorld, entityId: string): LocalWorld {
  if (!entityExists(world, entityId) || spatialChildren(world, entityId).length > 0) {
    throw new Error("Cannot remove missing entity or a spatial parent");
  }
  // Leave master data for historical references. Current components and relations
  // are removed together so a consumed object cannot be used again.
  const components = Object.fromEntries(Object.entries(world.components).map(([name, entries]) => [
    name, Object.fromEntries(Object.entries(entries).filter(([id]) => id !== entityId)),
  ])) as LocalWorld["components"];
  return withRelations({
    ...world, components,
    entities: { ...world.entities, [entityId]: { ...world.entities[entityId], exists: false } },
  }, world.relations.filter(relation => relation.subject !== entityId && relation.object !== entityId));
}

export function withRelations(world: LocalWorld, relations: readonly Relation[]): LocalWorld {
  const parents = spatialParents(relations);
  for (const relation of relations) {
    if (!Object.hasOwn(world.entities, relation.subject) || !world.entities[relation.subject].exists) {
      throw new Error("Relation subject does not exist");
    }
    if (relation.subject === relation.object) throw new Error("Self relation");
    if (relation.predicate === "locatedIn") {
      if (!Object.hasOwn(world.spaces, relation.object)) throw new Error("Unknown space parent");
    } else if (!Object.hasOwn(world.entities, relation.object) || !world.entities[relation.object].exists) {
      throw new Error("Relation object does not exist");
    }
  }
  for (const entity of Object.values(world.entities)) {
    if (Object.hasOwn(world.spaces, entity.id)) throw new Error("Entity and space share an ID");
    if (entity.exists) traceSpace(parents, entity.id);
  }
  return { ...world, relations: relations.map(relation => ({ ...relation })) };
}
