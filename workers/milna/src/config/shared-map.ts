import mapData from "../../../../worldbuilding/daily-life/simulation.json" with { type: "json" };
import type { LocalWorld, Space } from "../domain/local-world.js";

interface MapPlace { name: string; kind: string; rect_m?: number[]; town_position_m?: number[] }
interface MapEdge { from: string; to: string; kind: string; distance_m?: number; door_position_m?: number[] }

const map = mapData as { places: Record<string, MapPlace>; movement: { bidirectional: boolean; edges: Record<string, MapEdge> };
  town_map: { reference_walking_speed_m_per_min: number } };

const center = (place: MapPlace): number[] | undefined => place.rect_m
  ? [place.rect_m[0] + place.rect_m[2] / 2, place.rect_m[1] + place.rect_m[3] / 2]
  : undefined;
const distance = (a: number[], b: number[]) => Math.hypot(a[0] - b[0], a[1] - b[1]);

export const placeLabels = Object.fromEntries(Object.entries(map.places).map(([id, place]) => [id, place.name]));

export const scheduledSpeed = map.town_map.reference_walking_speed_m_per_min / 60;

export function scheduledMap(): Pick<LocalWorld, "spaces" | "connections"> {
  const spaces: Record<string, Space> = Object.fromEntries(Object.entries(map.places).map(([id, place]) => {
    const outdoors = ["nature", "outdoors"].includes(place.kind) || id === "milna-home" || id === "school";
    return [id, { id, outdoors, hasWindow: id === "home-2f/milna", safeToRest: !outdoors }];
  }));
  const connections: LocalWorld["connections"][number][] = [];
  for (const edge of Object.values(map.movement.edges)) {
    // Town paths have measured distances. A door path uses the actual room
    // centers and door coordinates. Vertical length is a 5 m test estimate
    // because the map contains no floor height or stair tread distance.
    const door = edge.door_position_m;
    const from = center(map.places[edge.from]);
    const to = center(map.places[edge.to]);
    const distanceM = Math.max(1, edge.distance_m ?? (door
      ? (from ? distance(from, door) : 0) + (to ? distance(to, door) : 0) : 5));
    connections.push({ from: edge.from, to: edge.to, distanceM, traversable: true });
    if (map.movement.bidirectional) connections.push({ from: edge.to, to: edge.from, distanceM, traversable: true });
  }
  return { spaces, connections };
}
