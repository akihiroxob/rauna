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

/** 学校年度。第4月1日に始まり、翌年の第3月30日まで続く。年渡りと余白の日はその年の年度に入る。 */
export function schoolYearAt(time: WorldTime): number {
  const today = raunaDate(time);
  return today.day.kind === "month" && today.day.month < 4 ? today.year - 1 : today.year;
}

/**
 * 初等学校からの学年。年度の初日に6歳になっている子が1年生になり、第4月1日に1つ上がる。
 * まだ入学していなければ0を返す。
 */
export function gradeAt(birth: Birthday, time: WorldTime): number {
  const enters = birth.year + 6 + (birth.month > 4 || birth.month === 4 && birth.day > 1 ? 1 : 0);
  return Math.max(0, schoolYearAt(time) - enters + 1);
}

/** 学校の段階と年数。初等学校6年、中等学校3年、高等学校3年、大学校4年。 */
const schools = [["初等学校", 6], ["中等学校", 3], ["高等学校", 3], ["大学校", 4]] as const;

/** 初等学校から数えた学年を、学校の名前と、その学校での学年に直す。範囲の外なら undefined。 */
export function schoolGrade(grade: number): { school: string; grade: number } | undefined {
  let rest = grade;
  for (const [school, years] of schools) {
    if (rest >= 1 && rest <= years) return { school, grade: rest };
    rest -= years;
  }
  return undefined;
}
