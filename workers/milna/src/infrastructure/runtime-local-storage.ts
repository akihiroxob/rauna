import { withRelations, type LocalWorld, type Relation } from "../domain/local-world.js";
import type { WorldTime } from "../domain/time.js";
import { bool, number, rows, syncRows, text, type Row } from "./runtime-sqlite-rows.js";

type Field = readonly [property: string, column: string, type: "number" | "text" | "bool" | "nullableText"];
const components: Readonly<Record<keyof LocalWorld["components"], readonly Field[]>> = {
  physical: [["massG", "mass_g", "number"], ["volumeCm3", "size_cm3", "number"], ["movable", "movable", "bool"]],
  appearance: [["color", "color", "text"], ["shape", "shape", "text"], ["pattern", "pattern", "nullableText"]],
  surface: [["areaCm2", "area_cm2", "number"], ["maxLoadG", "max_load_g", "number"]],
  mobility: [["speedMps", "speed_mps", "number"]],
  manipulator: [["capacityCount", "capacity_count", "number"], ["maxLoadG", "max_load_g", "number"]],
  container: [["capacityCm3", "capacity_cm3", "number"], ["isOpen", "is_open", "bool"]],
  information: [["knowledgeSourceId", "knowledge_source_id", "text"]],
  body: [["energy", "energy", "number"], ["fatigue", "fatigue", "number"], ["hydration", "hydration", "number"], ["health", "health", "number"]],
  nutrition: [
    ["energyGain", "energy_gain", "number"], ["hydrationGain", "hydration_gain", "number"],
    ["servings", "servings", "number"], ["taste", "taste", "text"], ["edible", "edible", "bool"],
  ],
  thermal: [["temperatureC", "temperature_c", "number"]],
  biological: [["growth", "growth", "number"], ["hydration", "hydration", "number"], ["alive", "alive", "bool"]],
};

function encodeField(value: unknown, type: Field[2]): SqlStorageValue {
  if (type === "bool" && typeof value === "boolean") return Number(value);
  if (type === "number" && typeof value === "number" && Number.isFinite(value)) return value;
  if ((type === "text" || type === "nullableText") && typeof value === "string") return value;
  if (type === "nullableText" && value === null) return null;
  throw new Error("Invalid component value");
}

function decodeField(row: Row, column: string, type: Field[2]): unknown {
  switch (type) {
    case "bool": return bool(row, column);
    case "number": return number(row, column);
    case "text": return text(row, column);
    case "nullableText": return row[column] === null ? null : text(row, column);
  }
}

function tableName(component: string): string {
  return `component_${component}_states`;
}

export function saveLocal(sql: SqlStorage, worldId: string, regionId: string, local: LocalWorld, at: WorldTime) {
  // The graph validator runs before SQL so an invalid parent never results in
  // a partially written or cyclic graph.
  withRelations(local, local.relations);
  syncRows(sql, "spaces", ["space_id"], Object.values(local.spaces).map(space => ({
    space_id: space.id, region_id: regionId, name: space.id,
    kind: space.outdoors ? "outdoor" : space.id === "school" ? "school" : "room",
    is_active: 1, has_window: Number(space.hasWindow), safe_to_rest: space.safeToRest === undefined ? null : Number(space.safeToRest),
  })));
  syncRows(sql, "space_connections", ["from_space_id", "to_space_id"], local.connections.map(edge => ({
    from_space_id: edge.from, to_space_id: edge.to, distance_m: edge.distanceM, traversable: Number(edge.traversable),
  })), true);
  syncRows(sql, "entities", ["entity_id"], Object.values(local.entities).map(entity => ({
    entity_id: entity.id, world_id: worldId, kind: entity.kind, name: entity.label ?? entity.id,
  })));
  syncRows(sql, "entity_states", ["entity_id"], Object.values(local.entities).map(entity => ({
    entity_id: entity.id, exists_flag: Number(entity.exists), updated_at: at,
  })));
  syncRows(sql, "entity_relations", ["subject_id", "relation_group", "relation_key"], local.relations.map(relation => ({
    subject_id: relation.subject, relation_group: relation.group,
    relation_key: relation.group === "spatial" ? "parent" : `${relation.predicate}:${relation.object}`,
    predicate: relation.predicate, object_id: relation.object, updated_at: at,
  })), true);
  syncRows(sql, "space_environment_states", ["space_id"], Object.entries(local.environments).map(([id, value]) => ({
    space_id: id, temperature_c: value.temperatureC, wetness: value.wetness, updated_at: at,
  })), true);

  for (const component of Object.keys(components) as (keyof LocalWorld["components"])[]) {
    const fields = components[component];
    const desired = Object.entries(local.components[component]).map(([id, value]) => {
      if (!local.entities[id]?.exists) throw new Error("Component owner does not exist");
      const data = value as unknown as Record<string, unknown>;
      const row: Row = { entity_id: id, updated_at: at };
      for (const [property, column, type] of fields) {
        row[column] = encodeField(data[property] ?? (property === "hydrationGain" ? 0 : data[property]), type);
      }
      if (component === "mobility") row.mode = "walk";
      return row;
    });
    syncRows(sql, tableName(component), ["entity_id"], desired, true);
  }
}

export function loadLocal(sql: SqlStorage, worldId: string, knowledgeSources: LocalWorld["knowledgeSources"]): LocalWorld {
  const spaces = Object.fromEntries(rows(sql, "spaces").map(row => [text(row, "space_id"), {
    id: text(row, "space_id"), outdoors: ["outdoor", "road"].includes(text(row, "kind")), hasWindow: bool(row, "has_window"),
    ...(row.safe_to_rest !== null ? { safeToRest: bool(row, "safe_to_rest") } : {}),
  }]));
  const connections = rows(sql, "space_connections").map(row => ({
    from: text(row, "from_space_id"), to: text(row, "to_space_id"), distanceM: number(row, "distance_m"), traversable: bool(row, "traversable"),
  }));
  const entities = Object.fromEntries(sql.exec<Row>(
    "SELECT e.*, s.exists_flag FROM entities e JOIN entity_states s USING(entity_id) WHERE e.world_id=? ORDER BY e.entity_id", worldId,
  ).toArray().map(row => [text(row, "entity_id"), {
    id: text(row, "entity_id"), kind: text(row, "kind"), label: text(row, "name"), exists: bool(row, "exists_flag"),
  }]));
  const relations = rows(sql, "entity_relations").map(row => ({
    subject: text(row, "subject_id"), group: text(row, "relation_group"), predicate: text(row, "predicate"), object: text(row, "object_id"),
  })) as Relation[];
  const environments = Object.fromEntries(rows(sql, "space_environment_states").map(row => [text(row, "space_id"), {
    temperatureC: number(row, "temperature_c"), wetness: number(row, "wetness"),
  }]));
  const currentComponents = Object.fromEntries(Object.entries(components).map(([component, fields]) => [
    component, Object.fromEntries(rows(sql, tableName(component)).map(row => [text(row, "entity_id"),
      Object.fromEntries(fields.map(([property, column, type]) => [property, decodeField(row, column, type)])),
    ])),
  ])) as unknown as LocalWorld["components"];
  const local = { spaces, connections, entities, relations, environments, components: currentComponents, knowledgeSources };
  return withRelations(local, relations);
}
