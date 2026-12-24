import { raunaDate, type WorldTime } from "./time.js";

/** ラウナ暦の生年月日。年渡りと余白の日には生まれていない前提で、月日で持つ。 */
export interface Birthday {
  readonly year: number;
  readonly month: number;
  readonly day: number;
}

export function birthday(year: number, month: number, day: number): Birthday {
  if (!Number.isSafeInteger(year) || !Number.isSafeInteger(month) || month < 1 || month > 12 ||
      !Number.isSafeInteger(day) || day < 1 || day > 30) throw new RangeError("Invalid Rauna birthday");
  return { year, month, day };
}

/** その世界時刻での満年齢。誕生日の当日に1つ上がる。年渡りと余白の日は第12月より後。 */
export function ageAt(birth: Birthday, time: WorldTime): number {
  const today = raunaDate(time);
  const passed = today.day.kind !== "month" || today.day.month > birth.month ||
    today.day.month === birth.month && today.day.day >= birth.day;
  const age = today.year - birth.year - (passed ? 0 : 1);
  if (age < 0) throw new RangeError("Time before birth");
  return age;
}
