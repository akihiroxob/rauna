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

// The encounter is described in worldbuilding/daily-life/README.md §2.2.
// The date is unspecified, so this seed leaves it unknown.
export const firstMeetingWithFia: Readonly<TaggedMemory> = {
  id: "preset:fia-first-meeting",
  activityId: null,
  occurredAt: null,
  expiresAt: null,
  text: "フィアと初めて話したのは、街の図書館。フィアが地図でノラセラの川を上流へたどっていて、ミルナは上流の澄んだ沢の話をした。その後も図書館で会い、海や森の話をして仲良くなった。",
  tags: ["friendship", "fia", "library"],
};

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
