export interface Space {
  id: string;
  outdoors: boolean;
  hasWindow: boolean;
}

export interface Entity {
  id: string;
  kind: string;
  exists: boolean;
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
  hydrationGain: number;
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

type SpatialRelation = {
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
  components: {
    physical: Readonly<Record<string, { massG: number; volumeCm3: number; movable: boolean }>>;
    surface: Readonly<Record<string, { areaCm2: number; maxLoadG: number }>>;
    mobility: Readonly<Record<string, { speedMps: number }>>;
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
