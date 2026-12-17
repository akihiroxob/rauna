import type { Activity } from "../domain/breakfast.js";

export interface Fact extends Activity {
  id: number;
}

// This local adapter understands a single question. Only a completed action
// supplies the fact used by the answer.
export function answerDemoQuestion(text: string, breakfast: Fact | undefined) {
  if (!/^朝[、には]?(?:なに|何)を?食べた[？?]?$/.test(text.trim())) {
    return { text: "「朝なに食べた？」と聞いてみてね。", usedFactIds: [] };
  }
  if (!breakfast) {
    return { text: "今朝はまだ朝ごはんを食べていないよ。", usedFactIds: [] };
  }
  return { text: "朝はリンゴを食べたよ。", usedFactIds: [breakfast.id] };
}
