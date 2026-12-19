import { plannedAt, planDay, type DailyPlan } from "../config/shared-plan.js";
import type { SettledCommitment } from "../domain/commitments.js";
import { spaceOf, withRelations, type LocalWorld } from "../domain/local-world.js";
import { energyCritical, fatigueCritical } from "../domain/world-laws.js";
import type { Operation } from "../domain/operations.js";
import { daySeconds, worldTime, type WorldTime } from "../domain/time.js";
import type { RuntimeConfig } from "./runtime-config.js";
import type { RuntimeState } from "./simulation-runtime.js";

export function scheduledCommitments(at: WorldTime, plan: DailyPlan): SettledCommitment[] {
  const midnight = Math.floor(at / daySeconds) * daySeconds;
  return plan.days[planDay(at, plan)].map((event, index, day) => ({
    id: `day-${midnight / daySeconds}:plan-${event.start}`,
    purpose: event.id === "bedtime" ? "sleep" : event.id,
    locationId: event.place, startsAt: worldTime(midnight + event.start * 60),
    endsAt: worldTime(midnight + (day[index + 1]?.start ?? 1440) * 60),
    importance: 1, status: "pending",
  }));
}

function mealKind(id: string, place: string): string | undefined {
  if (id === "lunch") return place === "school-1f/lunch" ? "schoolLunch" : "homeLunch";
  return ["breakfast", "snack", "dinner"].includes(id) ? id : undefined;
}

// Meals are external world events. The item is placed in the dining space at
// its scheduled time; it can only affect the body through grasp and consume.
export function provideScheduledMeal(state: RuntimeState, config: RuntimeConfig): RuntimeState {
  if (!config.dailyPlan) return state;
  const { event, startsAt } = plannedAt(state.execution.at, config.dailyPlan);
  if (startsAt !== state.execution.at) return state;
  const kind = mealKind(event.id, event.place);
  const variants = kind && config.mealMenus?.[kind];
  if (!variants || !variants.length || !kind) return state;
  const menu = variants[Math.floor(startsAt / daySeconds) % variants.length];
  if (!menu.length) return state;
  const energyGain = (kind === "snack" ? .22 : .52) / menu.length;
  const hydrationGain = (kind === "snack" ? .12 : .23) / menu.length;
  let local = state.execution.local;
  const supplies = [...state.supplies];
  for (const [index, label] of menu.entries()) {
    const id = `meal_${startsAt}_${index}`;
    if (Object.hasOwn(local.entities, id)) continue;
    // Normalized game parameters, not real nutritional estimates. The
    // setting does not specify the taste of each dish.
    local = withRelations({
      ...local,
      entities: { ...local.entities, [id]: { id, kind: "meal", label, exists: true } },
      components: {
        ...local.components,
        physical: { ...local.components.physical, [id]: { massG: 300, volumeCm3: 300, movable: true } },
        nutrition: { ...local.components.nutrition, [id]: { servings: 1, energyGain, hydrationGain, taste: "unknown", edible: true } },
      },
    }, [...local.relations, { group: "spatial", subject: id, predicate: "locatedIn", object: event.place }]);
    supplies.push({ entityId: id, at: startsAt, servings: 1 });
  }
  return { ...state, execution: { ...state.execution, local }, supplies };
}

interface Route { next: string; seconds: number }

// Search the known, bidirectional walking graph. Each edge is still executed
// by the ordinary move operation and validated against the Actual World.
function route(config: RuntimeConfig, from: string, to: string): Route | undefined {
  if (from === to) return;
  const pending = new Map<string, Route>([[from, { next: from, seconds: 0 }]]);
  const settled = new Set<string>();
  while (pending.size) {
    const [place, path] = [...pending].sort((a,b) => a[1].seconds - b[1].seconds || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))[0];
    pending.delete(place);
    if (place === to) return path;
    settled.add(place);
    for (const edge of config.prior.knownConnections) {
      if (edge.from !== place || edge.traversable === false || settled.has(edge.to)) continue;
      const seconds = path.seconds + Math.max(1, Math.ceil(edge.distanceM / config.abilities.speedMps));
      const previous = pending.get(edge.to);
      if (!previous || seconds < previous.seconds) pending.set(edge.to, { next: place === from ? edge.to : path.next, seconds });
    }
  }
}

export function scheduledOperation(state: RuntimeState, config: RuntimeConfig): Operation {
  const plan = config.dailyPlan!;
  const at = state.execution.at;
  const { event, next, startsAt, endsAt } = plannedAt(at, plan);
  const actorId = state.belief.agentId;
  const location = state.belief.facts.find(fact => fact.subjectId === actorId && fact.predicate === "location")?.value;
  const place = typeof location === "string" && location.startsWith("space:") ? location.slice(6) : undefined;
  const wait = { kind: "wait", actorId, durationSec: Math.min(60, endsAt - at) } as const;
  if (!place) return wait;
  const move = (next: string): Operation => ({ kind: "move", actorId, destinationId: next });
  // A travel event starts at its source. If already on the route, continue
  // toward the next scheduled place, never return to the source to restart it.
  const destination = event.to ?? next.place;
  const travel = event.to !== undefined || event.id.startsWith("leave-") || event.id === "way-home" || event.id === "forest-exploration";
  if (travel && destination !== event.place) {
    const path = route(config, place, destination);
    if (path) return move(path.next);
    if (place !== destination) return wait;
    return wait;
  }
  if (place !== event.place) {
    const path = route(config, place, event.place);
    return path ? move(path.next) : wait;
  }
  const upcoming = route(config, place, next.place);
  const departure = endsAt - (upcoming?.seconds ?? 0);
  if (upcoming && at >= departure) return move(upcoming.next);
  const available = Math.min(1800, departure - at);
  if (available <= 0) return wait;

  const meal = mealKind(event.id, event.place);
  if (meal) {
    const prefix = `meal_${startsAt}_`;
    const food = state.belief.facts.filter(fact => fact.subjectId.startsWith(prefix) && fact.predicate === "existence" && fact.value === true);
    for (const fact of food) {
      const id = fact.subjectId;
      const foodLocation = state.belief.facts.find(item => item.subjectId === id && item.predicate === "location")?.value;
      if (foodLocation === `heldBy:${actorId}` && available >= 180) return { kind: "consume", actorId, targetId: id, amount: 1 };
      if (foodLocation === `space:${place}` && available >= 181) return { kind: "grasp", actorId, targetId: id };
    }
    // Without a confirmed menu, or after eating, record time spent at the
    // meal location without claiming an additional consumption.
    return { kind: "routine", actorId, place, eventId: event.id, label: "食事の時間を過ごす。", durationSec: available };
  }
  if (event.id === "bedtime") return { kind: "rest", actorId, durationSec: available };
  const ownBody = state.belief.facts.filter(fact => fact.subjectId === actorId);
  const energy = ownBody.find(fact => fact.predicate === "body.energy")?.value;
  const fatigue = ownBody.find(fact => fact.predicate === "body.fatigue")?.value;
  if (typeof energy === "number" && energyCritical(energy) || typeof fatigue === "number" && fatigueCritical(fatigue)) {
    return state.execution.local.spaces[place].safeToRest !== false ? { kind: "rest", actorId, durationSec: available } : wait;
  }
  return { kind: "routine", actorId, place, eventId: event.id, label: event.activity, durationSec: available };
}

// Clothing is a coarse actual state. Change it at the intended place once
// the appointment starts (or after a delayed arrival), and persist it.
export function applyScheduledWear(state: RuntimeState, config: RuntimeConfig): RuntimeState {
  if (!config.dailyPlan) return state;
  const { event } = plannedAt(state.execution.at, config.dailyPlan);
  if (spaceOf(state.execution.local, state.belief.agentId) !== event.place || state.scheduledWear === event.wear) return state;
  return { ...state, scheduledWear: event.wear };
}

export function scheduledSituation(state: RuntimeState, config: RuntimeConfig) {
  if (!config.dailyPlan) return undefined;
  const at = state.execution.at;
  const { event } = plannedAt(at, config.dailyPlan);
  const op = state.execution.running?.operation;
  const location = state.belief.facts.find(fact => fact.subjectId === state.belief.agentId && fact.predicate === "location")?.value;
  const place = typeof location === "string" && location.startsWith("space:") ? location.slice(6) : undefined;
  const activity = op?.kind === "routine" ? op.label : op?.kind === "move" ? "移動中" :
    op?.kind === "consume" || op?.kind === "grasp" ? "食事中" : op?.kind === "rest" ? event.id === "bedtime" ? "眠っている" : "休憩中" : "待機中";
  return { eventId: event.id, wear: state.scheduledWear ?? "pajamas", place, placeLabel: place ? config.placeLabels?.[place] ?? config.dailyPlan.places[place] ?? place : undefined, activity };
}
