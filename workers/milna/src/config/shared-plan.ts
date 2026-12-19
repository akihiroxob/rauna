import planData from "../../../../assets/schedule/milna-plan.json" with { type: "json" };
import { daySeconds, raunaDate, worldTime, type WorldTime } from "../domain/time.js";

export interface PlanEvent {
  start: number;
  id: string;
  place: string;
  to?: string;
  wear: string;
  activity: string;
}

export interface DailyPlan {
  version: number;
  weekdays: readonly string[];
  schoolBreak: string;
  breaks: readonly { from: { month: number; day: number }; through: { month: number; day: number } }[];
  places: Readonly<Record<string, string>>;
  days: Readonly<Record<string, readonly PlanEvent[]>>;
}

export const sharedPlan: DailyPlan = planData;

export function schoolBreakAt(at: WorldTime, plan = sharedPlan): boolean {
  const date = raunaDate(at);
  if (date.day.kind !== "month") return true;
  const mmdd = date.day.month * 100 + date.day.day;
  return plan.breaks.some(range => {
    const from = range.from.month * 100 + range.from.day;
    const through = range.through.month * 100 + range.through.day;
    return from <= through ? mmdd >= from && mmdd <= through : mmdd >= from || mmdd <= through;
  });
}

export function planDay(at: WorldTime, plan = sharedPlan) {
  return schoolBreakAt(at, plan) ? plan.schoolBreak : plan.weekdays[raunaDate(at).weekday - 1];
}

export function plannedAt(at: WorldTime, plan = sharedPlan) {
  const midnight = Math.floor(at / daySeconds) * daySeconds;
  const day = planDay(at, plan);
  const events = plan.days[day];
  const minute = Math.floor((at - midnight) / 60);
  let index = events.length - 1;
  while (events[index].start > minute) index--;
  const event = events[index];
  const next = events[index + 1];
  const endsAt = worldTime(midnight + (next?.start ?? 1440) * 60);
  return { day, event, startsAt: worldTime(midnight + event.start * 60), endsAt,
    next: next ?? plan.days[planDay(endsAt, plan)][0] };
}
