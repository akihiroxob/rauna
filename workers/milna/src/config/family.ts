import { birthday } from "../domain/birthday.js";

// 生年月日は世界設定（worldbuilding/daily-life/README.md）に合わせる。
// 共暦2460年の年末に、ミルナ8歳、アルノ36歳、ティレナ34歳、ノル4歳、エルナ65歳、
// リネとレノ8歳、フィア9歳になる。2460年度はミルナ、リネ、レノが2年生、フィアが3年生。
export const birthdays = {
  milna: birthday(2452, 9, 12),
  arno: birthday(2424, 7, 14),
  tirena: birthday(2426, 4, 9),
  nol: birthday(2456, 10, 25),
  elna: birthday(2395, 11, 18),
  rine: birthday(2452, 6, 8),
  reno: birthday(2452, 11, 6),
  fia: birthday(2451, 5, 20),
} as const;
