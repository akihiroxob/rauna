import type { Activity } from "../domain/breakfast.js";
import type { MealMemory } from "../domain/experience.js";
import type { RoutineActivity } from "../domain/routine.js";

export interface Fact extends Activity {
  id: number;
}

const routineLines: Record<RoutineActivity, string> = {
  school: "学校に行ったよ。",
  rest: "家でひと休みしたよ。",
  sleep: "夜は眠りについたよ。",
};

export function answerDemoQuestion(
  text: string,
  breakfast: Fact | undefined,
  routine: readonly { id: number; kind: RoutineActivity }[],
) {
  if (/^今日[、は]?(?:なに|何)(?:を)?してた[？?]?$/.test(text.trim())) {
    const lines = [
      ...(breakfast ? ["朝はリンゴを食べたよ。"] : []),
      ...routine.map(activity => routineLines[activity.kind]),
    ];
    return {
      text: lines.join("") || "今日はまだ話せる出来事がないよ。",
      usedFactIds: [...(breakfast ? [breakfast.id] : []), ...routine.map(activity => activity.id)],
    };
  }
  if (!/^朝[、には]?(?:なに|何)を?食べた[？?]?$/.test(text.trim())) {
    return { text: "「朝なに食べた？」か「今日は何してた？」と聞いてみてね。", usedFactIds: [] };
  }
  if (!breakfast) {
    return { text: "今朝はまだ朝ごはんを食べていないよ。", usedFactIds: [] };
  }
  return { text: "朝はリンゴを食べたよ。", usedFactIds: [breakfast.id] };
}

export function answerMemoryQuestion(memory: MealMemory | undefined) {
  if (!memory) return { text: "覚えている朝ごはんの話はないよ。", usedFactIds: [] };
  const memories: Record<MealMemory["kind"], string> = {
    "sweet-apple": "甘いリンゴを食べた朝を覚えてるよ。",
  };
  return { text: memories[memory.kind], usedFactIds: [memory.id] };
}
