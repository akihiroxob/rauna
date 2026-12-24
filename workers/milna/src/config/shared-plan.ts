import planData from "../../../../assets/schedule/milna-plan.json" with { type: "json" };
import { daySeconds, raunaDate, worldTime, type WorldTime } from "../domain/time.js";
import { gradeAt } from "../domain/birthday.js";
import { birthdays } from "./family.js";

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
  /** Public holidays. Schools close on them, so each is also in breaks. */
  holidays: readonly { id: string; name: string; from: { month: number; day: number }; through: { month: number; day: number } }[];
  places: Readonly<Record<string, string>>;
  days: Readonly<Record<string, readonly PlanEvent[]>>;
}

export const sharedPlan: DailyPlan = planData;

type Range = DailyPlan["breaks"][number];

function within(range: Range, mmdd: number): boolean {
  const from = range.from.month * 100 + range.from.day;
  const through = range.through.month * 100 + range.through.day;
  return from <= through ? mmdd >= from && mmdd <= through : mmdd >= from || mmdd <= through;
}

export function schoolBreakAt(at: WorldTime, plan = sharedPlan): boolean {
  const date = raunaDate(at);
  if (date.day.kind !== "month") return true;
  const mmdd = date.day.month * 100 + date.day.day;
  return plan.breaks.some(range => within(range, mmdd));
}

/** The public holiday on this date, if any. */
export function holidayAt(at: WorldTime, plan = sharedPlan): string | undefined {
  const date = raunaDate(at);
  if (date.day.kind !== "month") return undefined;
  const mmdd = date.day.month * 100 + date.day.day;
  return plan.holidays.find(range => within(range, mmdd))?.name;
}

// The shared plan names Milna's classroom without a grade. Her grade on that
// day decides the room: grades 1-3 are on the first floor, 4-6 on the second.
// Secondary school has no floor plan yet, so the sixth-grade room stands in.
export const classroomPlace = "school/classroom";

export function classroomAt(at: WorldTime): string {
  const grade = Math.min(Math.max(gradeAt(birthdays.milna, at), 1), 6);
  return `school-${grade <= 3 ? 1 : 2}f/grade-${grade}`;
}

function located(event: PlanEvent, at: WorldTime): PlanEvent {
  if (event.place !== classroomPlace && event.to !== classroomPlace) return event;
  const room = classroomAt(at);
  return { ...event, place: event.place === classroomPlace ? room : event.place,
    ...(event.to === undefined ? {} : { to: event.to === classroomPlace ? room : event.to }) };
}

/** The events of one plan day, with Milna's classroom resolved for that date. */
export function eventsOn(at: WorldTime, plan = sharedPlan): readonly PlanEvent[] {
  return plan.days[planDay(at, plan)].map(event => located(event, at));
}

export function planDay(at: WorldTime, plan = sharedPlan) {
  return schoolBreakAt(at, plan) ? plan.schoolBreak : plan.weekdays[raunaDate(at).weekday - 1];
}

export function plannedAt(at: WorldTime, plan = sharedPlan) {
  const midnight = Math.floor(at / daySeconds) * daySeconds;
  const day = planDay(at, plan);
  const events = eventsOn(at, plan);
  const minute = Math.floor((at - midnight) / 60);
  let index = events.length - 1;
  while (events[index].start > minute) index--;
  const event = events[index];
  const next = events[index + 1];
  const endsAt = worldTime(midnight + (next?.start ?? 1440) * 60);
  return { day, event, startsAt: worldTime(midnight + event.start * 60), endsAt,
    next: next ?? eventsOn(endsAt, plan)[0] };
}
