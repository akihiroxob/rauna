export type QuestionIntent = "breakfast" | "today" | "other";

export function knownQuestion(text: string): QuestionIntent {
  if (/^今日[、は]?(?:なに|何)(?:を)?してた[？?]?$/.test(text.trim())) return "today";
  if (/^朝[、には]?(?:なに|何)を?食べた[？?]?$/.test(text.trim())) return "breakfast";
  return "other";
}
