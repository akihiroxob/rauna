declare const realTimeBrand: unique symbol;
declare const worldTimeBrand: unique symbol;

export type RealTime = number & { readonly [realTimeBrand]: true };
export type WorldTime = number & { readonly [worldTimeBrand]: true };

const SECONDS_PER_DAY = 86_400;

// Match the firmware's JST midnight anchor, including its year-end convention.
export const WORLD_EPOCH_MS = Date.UTC(2025, 11, 31, 15);
const EPOCH_YEAR = 2026;
const RAUNA_EPOCH_YEAR = 2460;

export function realTime(value: number): RealTime {
  if (!Number.isSafeInteger(value) || Math.abs(value) > 8.64e15) {
    throw new RangeError("Invalid UTC epoch milliseconds");
  }
  return value as RealTime;
}

export function worldTime(value: number): WorldTime {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError("Invalid world seconds");
  }
  return value as WorldTime;
}

export function toWorldTime(now: RealTime, epoch: RealTime): WorldTime {
  return worldTime(Math.floor((now - epoch) / 1000));
}

export type CalendarDay =
  | { kind: "month"; month: number; day: number }
  | { kind: "extra" }
  | { kind: "year-end"; day: number };

export function raunaDate(time: WorldTime): { year: number; day: CalendarDay } {
  const date = new Date(Date.UTC(EPOCH_YEAR, 0, 1) + time * 1000);
  const year = date.getUTCFullYear();
  if (!Number.isFinite(year)) throw new RangeError("Date outside calendar range");
  const yearStart = Date.UTC(year, 0, 1);
  const ordinal = Math.floor((date.getTime() - yearStart) / 1000 / SECONDS_PER_DAY);
  const raunaYear = RAUNA_EPOCH_YEAR + year - EPOCH_YEAR;
  if (ordinal < 360) {
    return {
      year: raunaYear,
      day: { kind: "month", month: Math.floor(ordinal / 30) + 1, day: ordinal % 30 + 1 },
    };
  }
  const leap = (Date.UTC(year + 1, 0, 1) - yearStart) / 1000 / SECONDS_PER_DAY === 366;
  if (leap && ordinal === 360) return { year: raunaYear, day: { kind: "extra" } };
  return { year: raunaYear, day: { kind: "year-end", day: ordinal - 359 - Number(leap) } };
}
