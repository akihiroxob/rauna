import assert from "node:assert/strict";
import test from "node:test";
import { convertKana, readReading, readsAs } from "../.build/test/application/kana-conversion.mjs";

const model = candidates => ({ provider: "ollama", model: "fixture", async complete() {
  return { output: { candidates }, inputTokens: 1, outputTokens: 1 };
} });

test("a candidate must read exactly as the kana that was typed", () => {
  for (const [candidate, reading] of [
    ["今日は楽しかった", "きょうはたのしかった"], ["ラーメン食べたい！", "らーめんたべたい！"], ["3時に行くね", "さんじにいくね"],
    ["一緒に遊ぼう", "いっしょにあそぼう"], ["橋", "はし"], ["時々", "ときどき"],
    ["算数のテスト100点だった", "さんすうのてすと100てんだった"], ["3時に行くね", "3じにいくね"],
  ]) assert.ok(readsAs(candidate, reading), candidate);
  for (const [candidate, reading] of [
    ["今日はとても楽しかった", "きょうはたのしかった"], ["今日は楽しかったよ", "きょうはたのしかった"], ["晴れです。", "きょうのてんきは？"],
    ["楽しい", "たのしいよ"], ["OK", "おっけー"], ["楽しい😊", "たのしい"],
    ["テスト90点", "てすと100てん"], ["テスト点", "てすと100てん"],
  ]) assert.ok(!readsAs(candidate, reading), candidate);
});

test("kanji taught in elementary school come first, and replies, duplicates and the reading itself are dropped", async () => {
  assert.deepEqual(await convertKana(model(["一緒に遊ぼう", "いっしょに遊ぼう", "いっしょにあそぼう", "一緒に遊ぼう", "うん、遊ぼう！"]), "いっしょにあそぼう"),
    ["いっしょに遊ぼう", "一緒に遊ぼう"]);
  assert.deepEqual(await convertKana(model(["お母さん、今日は楽しかった", "お母さん、今日はたのしかった"]), "おかあさん、きょうはたのしかった"),
    ["お母さん、今日は楽しかった", "お母さん、今日はたのしかった"]);
  assert.deepEqual(await convertKana(model(["綺麗な花", "きれいな花"]), "きれいなはな"), ["きれいな花", "綺麗な花"]);
  // Anything taught by the sixth year keeps the model's order.
  assert.deepEqual(await convertKana(model(["映画の感想", "えいがの感想"]), "えいがのかんそう"), ["映画の感想", "えいがの感想"]);
  assert.deepEqual(await convertKana({ ...model(), complete: async () => ({ output: null }) }, "はし"), []);
});

test("only a short, non-empty reading is accepted", () => {
  assert.equal(readReading({ reading: "はし" }), "はし");
  for (const value of [null, {}, { reading: "" }, { reading: " " }, { reading: 1 }, { reading: "あ".repeat(61) }]) assert.equal(readReading(value), undefined);
});
