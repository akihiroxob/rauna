import type { ChatReply } from "./chat-session.js";

export type TestimonyRequest =
  | { kind: "remember"; flower: string }
  | { kind: "forget" }
  | { kind: "recall" };

export function readTestimonyRequest(question: string): TestimonyRequest | undefined {
  const text = question.trim();
  const remember = /^(?:私の|わたしの|僕の|ぼくの)?好きな花は[「『]?([\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー]{1,16})[」』]?[。．、,・\s]+覚えて(?:ね|おいて(?:ね)?)?[。！!]*$/u.exec(text);
  if (remember) return { kind: "remember", flower: remember[1] };
  if (/^(?:私の|わたしの|僕の|ぼくの)?好きな花(?:のこと)?(?:は|を)[、\s]*忘れて(?:ね)?[。！!]*$/u.test(text)) {
    return { kind: "forget" };
  }
  const asksToRecall = /^(?:私の|わたしの|僕の|ぼくの)?好きな花[、はを\s]*覚えて(?:る|いる)[？?]?$/u;
  const asksAboutOwnFlower = /^(?:私の|わたしの|僕の|ぼくの)好きな花(?:は|、)?(?:何|なに)(?:だっけ)?[？?]?$/u;
  if (asksToRecall.test(text) || asksAboutOwnFlower.test(text)) {
    return { kind: "recall" };
  }
}

export function testimonyReply(request: TestimonyRequest, flower: string | undefined): ChatReply {
  if (request.kind === "remember") {
    return { text: `「${request.flower}」が好きなんだね。覚えておくね！`, usedFactIds: [], source: "record" };
  }
  if (request.kind === "forget") {
    return { text: "好きな花の記憶を消したよ。", usedFactIds: [], source: "record" };
  }
  return flower === undefined
    ? { text: "うーん、好きな花は思い出せないな。", usedFactIds: [], source: "record" }
    : { text: `「${flower}」が好きって教えてくれたよ。`, usedFactIds: ["testimony:favorite-flower"], source: "record" };
}
