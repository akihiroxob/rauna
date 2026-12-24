import { birthday } from "../domain/birthday.js";

// 生年月日は世界設定（worldbuilding/daily-life/README.md）に合わせる。
// 共暦2460年の年末に、ミルナ8歳、アルノ36歳、ティレナ34歳、ノル4歳、エルナ65歳になる。
export const birthdays = {
  milna: birthday(2452, 2, 22),
  arno: birthday(2424, 7, 14),
  tirena: birthday(2426, 4, 9),
  nol: birthday(2456, 9, 3),
  elna: birthday(2395, 11, 18),
} as const;
