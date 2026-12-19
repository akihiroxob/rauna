import { worldTime, type WorldTime } from "./time.js";

export type MemoryId = number | string;
export const memoryTags = ["meal", "friendship", "fia", "library", "school", "rest", "sleep", "activity"] as const;

export interface Memory {
  id: string;
  activityId: number | null;
  occurredAt: WorldTime | null;
  expiresAt: WorldTime | null;
  text: string;
}

export interface TaggedMemory extends Memory {
  tags: readonly string[];
}

export function rememberApple(activityId: number, occurredAt: WorldTime): TaggedMemory {
  return {
    id: `activity:${activityId}`,
    activityId,
    occurredAt,
    expiresAt: worldTime(occurredAt + 7 * 86_400),
    text: "甘いリンゴを朝ごはんに食べたことを覚えている",
    tags: ["meal"],
  };
}
