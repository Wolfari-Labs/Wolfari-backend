import type { TimeRange } from './engine-types';
import {
  BREAK_MS,
  MAIN_MEALS,
  MEAL_BIT,
  MEAL_SPACING_MS,
  USUAL_BREAK,
  breakStart,
  mealAt,
  mealsCovered,
  mealsMissed,
  type MainMeal,
} from './meal-times';
import { fitVisit } from './opening-hours';
import {
  IDLE_FREE,
  idleCost,
  lateFinishCost,
  lateStartCost,
  longDayCost,
  longLegCost,
  PLAN_COST,
  transferBuffer,
  travelCost,
} from './plan-costs';
import type { Prepared, PreparedVisit, Sequence } from './prepare-day';

/**
 * Finds the best start times for one order of visits. Going through the order, it keeps a few
 * partial days that differ in when they end, what they cost and which meals are taken care of, so
 * that waiting for a better hour or stopping for lunch is weighed against the rest of the day.
 */
const STEP = 5 * 60000;
/** More partial days than this never changed a result in the benchmark. */
const KEPT = 6;
/** A drive this long takes the group to another part of the region. */
const FAR_MS = 15 * 60000;
const EVENING = 17.5 * 3600000;
const FORGIVEN_MS = 2 * 3600000;
const LATE = 21.5 * 3600000;
const roundUp = (ms: number) => Math.ceil(ms / STEP) * STEP;

export interface MealBreak extends TimeRange {
  kind: MainMeal;
}
interface Partial {
  endMs: number;
  cost: number;
  /** Meals taken, and meals a long visit leaves room for. */
  eaten: number;
  covered: number;
  lastMealMs: number;
  firstMs: number;
  waitingMs: number;
  /** The visit this partial day ends with, and the breaks just before it. */
  index: number;
  startMs: number;
  breaks: readonly MealBreak[];
  from: Partial | null;
}
export interface Timeline {
  /** Without the cost of places left out. */
  cost: number;
  travelMs: number;
  waitingMs: number;
  starts: ReadonlyMap<number, number>;
  breaks: readonly MealBreak[];
  /** Visits at a time that makes no sense: outside usual hours, or by day next to a whole-day place. */
  misfits: readonly number[];
}
export interface TimingFailure {
  reason: string;
  /** The visit that cannot be reached or timed. */
  index: number;
}
export const isTimed = (t: Timeline | TimingFailure): t is Timeline => 'starts' in t;

/** The way from the previous stop to the next one, with any meal breaks in between. */
interface Gap {
  readyMs: number;
  /** Waiting for a meal time. Unlike the pause after lunch, nobody enjoys it. */
  idleMs: number;
  breaks: readonly MealBreak[];
}
const gapCost = (gap: Gap, waitingMs: number, since: number) =>
  gap.breaks.length * PLAN_COST.openMeal +
  idleCost(gap.idleMs, freeIdle(gap, since, true)) +
  idleCost(waitingMs, freeIdle(gap, since, false));
function withBreak(
  gap: Gap,
  kind: MainMeal,
  leavesMs: number,
  moveMs: number,
  midnight: number,
): Gap | null {
  // Eat where the group is, or drive first and eat near the next stop: whichever is ready sooner.
  const options = gap.breaks.length
    ? [[gap.readyMs, 0]]
    : [
        [leavesMs, moveMs],
        [leavesMs + moveMs, 0],
      ];
  let best: Gap | null = null;
  for (const [fromMs, thenMs] of options) {
    const since = breakStart(kind, roundUp(fromMs) - midnight);
    if (since === null) continue;
    const startMs = midnight + since,
      endMs = startMs + BREAK_MS;
    if (!best || endMs + thenMs < best.readyMs)
      best = {
        readyMs: endMs + thenMs,
        idleMs: gap.idleMs + Math.max(0, startMs - fromMs),
        breaks: [...gap.breaks, { kind, startMs, endMs }],
      };
  }
  return best;
}
function gapsAfter(
  input: Prepared,
  label: Partial | null,
  leavesMs: number,
  moveMs: number,
  sameBlock: boolean,
): Gap[] {
  const gaps: Gap[] = [{ readyMs: leavesMs + moveMs, idleMs: 0, breaks: [] }];
  // A break before the first visit would only be a later start, and one within a place that fills
  // the day would cut the visit in two.
  if (!input.mealBreaks || !label || sameBlock) return gaps;
  for (const kind of MAIN_MEALS) {
    if ((label.eaten | label.covered) & MEAL_BIT[kind]) continue;
    for (const gap of [...gaps]) {
      const next = withBreak(gap, kind, leavesMs, moveMs, input.midnight);
      if (!next) continue;
      const last = gap.breaks.at(-1)?.startMs ?? label.lastMealMs;
      if (next.breaks.at(-1)!.startMs - last >= MEAL_SPACING_MS) gaps.push(next);
    }
  }
  return gaps;
}

function freeIdle({ breaks }: Gap, since: number, beforeMeal: boolean) {
  if (since >= EVENING || breaks.some((b) => b.kind === 'DINNER'))
    // One rest in the evening gap, wherever the meal falls in it.
    return beforeMeal ? IDLE_FREE.usual : IDLE_FREE.beforeEvening;
  return breaks.length && !beforeMeal ? IDLE_FREE.afterLunch : IDLE_FREE.usual;
}
/** Moves a break towards the usual hour, into time that would be spent waiting after it. */
function settleBreaks(breaks: readonly MealBreak[], waitingMs: number, midnight: number) {
  const last = breaks.at(-1);
  if (!last || waitingMs < STEP) return breaks;
  const wanted = midnight + USUAL_BREAK[last.kind] - last.startMs;
  const later = Math.floor(Math.min(waitingMs, Math.max(0, wanted)) / STEP) * STEP;
  return [
    ...breaks.slice(0, -1),
    { ...last, startMs: last.startMs + later, endMs: last.endMs + later },
  ];
}

function place(input: Prepared, visit: PreparedVisit, readyMs: number) {
  const fit = (ms: number) =>
    fitVisit(ms, visit.durationMs, input.windows, visit.hours, visit.v.lastAdmissionMs);
  const exact = fit(readyMs);
  if ('reason' in exact) return exact;
  // People plan in round numbers, unless rounding would cost the visit its place.
  const wanted = roundUp(exact.interval.startMs);
  if (wanted === exact.interval.startMs) return exact;
  const rounded = fit(wanted);
  return 'reason' in rounded || rounded.interval.startMs !== wanted ? exact : rounded;
}
function wrongTime({ goodTimes, durationMs, wrongTimeCost }: PreparedVisit, startMs: number) {
  if (!goodTimes.length) return 0;
  let missed = 1;
  for (const good of goodTimes) {
    const endMs = startMs + durationMs;
    const wanted = Math.min(durationMs, good.endMs - good.startMs);
    const overlap = Math.max(0, Math.min(endMs, good.endMs) - Math.max(startMs, good.startMs));
    // Half an hour late is a small loss, two hours late is a different experience.
    // But whoever comes late to a show has missed it.
    if (good.isShow && overlap < wanted) continue;
    const off = Math.max(good.startMs - startMs, endMs - good.endMs, 0) / FORGIVEN_MS;
    missed = Math.min(missed, (1 - overlap / wanted) * Math.min(1, off));
  }
  return Math.round(missed * wrongTimeCost);
}
function outsideEstimate({ hours, durationMs }: PreparedVisit, startMs: number) {
  if (!hours.preferredPeriods) return 0;
  let missed = 1;
  for (const open of hours.preferredPeriods)
    missed = Math.min(
      missed,
      1 -
        Math.max(0, Math.min(startMs + durationMs, open.endMs) - Math.max(startMs, open.startMs)) /
          durationMs,
    );
  return missed <= 0
    ? 0
    : PLAN_COST.outsideEstimate + Math.round(missed * PLAN_COST.outsideEstimateShare);
}

/** Keeps the cheapest partial days, and always the one that ends first. */
function keepBest(labels: Partial[]): Partial[] {
  labels.sort((a, b) => a.cost - b.cost || a.endMs - b.endMs || a.lastMealMs - b.lastMealMs);
  const kept: Partial[] = [];
  for (const label of labels)
    if (
      !kept.some(
        (k) =>
          k.endMs <= label.endMs &&
          k.eaten === label.eaten &&
          k.covered === label.covered &&
          k.lastMealMs <= label.lastMealMs,
      )
    )
      kept.push(label);
  if (kept.length <= KEPT) return kept;
  const earliest = kept.reduce((a, b) => (b.endMs < a.endMs ? b : a));
  const top = kept.slice(0, KEPT);
  if (!top.includes(earliest)) top[KEPT - 1] = earliest;
  return top;
}

function flexible(
  input: Prepared,
  visit: PreparedVisit,
  labels: readonly (Partial | null)[],
  moveMs: number,
  /** Same gate as the place that fills the day: one block, without a break in between. */
  sameBlock: boolean,
  fromBase: boolean,
  delaysOuting: boolean,
): Partial[] | string {
  const opens = input.windows[0].startMs;
  const next: Partial[] = [];
  let failure = visit.isMeal ? 'OUTSIDE_MEAL_TIME' : 'NO_AVAILABLE_WINDOW';
  for (const label of labels) {
    const leaves = label && !fromBase ? label.endMs : Math.max(opens, label?.endMs ?? opens);
    for (const gap of gapsAfter(input, label, leaves, moveMs, sameBlock)) {
      const tried = new Set<number>();
      for (const target of [gap.readyMs, ...visit.startTargets]) {
        if (target < gap.readyMs) continue;
        const fit = place(input, visit, target);
        if ('reason' in fit) {
          if (target === gap.readyMs) failure = fit.reason;
          continue;
        }
        const { startMs, endMs } = fit.interval;
        if (tried.has(startMs)) continue;
        tried.add(startMs);
        const last = gap.breaks.at(-1);
        let eaten = label?.eaten ?? 0,
          lastMealMs = last?.startMs ?? label?.lastMealMs ?? -Infinity;
        for (const { kind } of gap.breaks) eaten |= MEAL_BIT[kind];
        let covered = label?.covered ?? 0;
        const since = startMs - input.midnight,
          until = endMs - input.midnight;
        if (visit.isMeal) {
          const meal = mealAt(visit.meals, since);
          if (!meal || eaten & MEAL_BIT[meal] || startMs - lastMealMs < MEAL_SPACING_MS) {
            failure = 'OUTSIDE_MEAL_TIME';
            continue;
          }
          eaten |= MEAL_BIT[meal];
          lastMealMs = startMs;
        } else if (visit.durationMs >= 150 * 60000)
          covered |= mealsCovered(since, until, 90 * 60000);
        else covered |= mealsCovered(since, until, 40 * 60000) & visit.mealBits;
        const idle = startMs - Math.max(gap.readyMs, opens);
        const waiting = idle < STEP ? 0 : idle;
        next.push({
          endMs,
          cost:
            (label?.cost ?? 0) +
            (label ? gapCost(gap, waiting, since) : lateStartCost(waiting)) +
            wrongTime(visit, startMs) +
            outsideEstimate(visit, startMs) +
            (delaysOuting ? PLAN_COST.beforeWholeDay : 0),
          eaten,
          covered,
          lastMealMs,
          firstMs: label?.firstMs ?? startMs,
          waitingMs: (label?.waitingMs ?? 0) + gap.idleMs + waiting,
          index: visit.i,
          startMs,
          breaks: settleBreaks(gap.breaks, waiting, input.midnight),
          from: label,
        });
      }
    }
  }
  return next.length ? keepBest(next) : failure;
}
/** `checked` is false between two saved activities: their own conflict is not ours to solve. */
function saved(
  input: Prepared,
  visit: PreparedVisit,
  labels: readonly (Partial | null)[],
  moveMs: number,
  checked: boolean,
): Partial[] | string {
  const { startMs, endMs } = visit.v.interval!;
  const since = startMs - input.midnight,
    until = endMs - input.midnight;
  const isMeal = visit.isMeal || visit.v.isMeal || visit.v.node === null;
  // A lunch that cannot move is no reason to give the morning away.
  const lateStart = lateStartCost(Math.max(0, startMs - input.windows[0].startMs));
  const next: Partial[] = [];
  for (const label of labels) {
    const leaves = label?.endMs ?? Math.min(startMs, input.windows[0].startMs);
    for (const gap of gapsAfter(input, label, leaves, moveMs, false)) {
      if (gap.readyMs > startMs && (checked || gap.breaks.length)) continue;
      const waiting = Math.max(0, startMs - gap.readyMs);
      let eaten = label?.eaten ?? 0;
      for (const { kind } of gap.breaks) eaten |= MEAL_BIT[kind];
      const meals = mealsCovered(since, until, 30 * 60000);
      next.push({
        endMs: Math.max(label?.endMs ?? -Infinity, endMs),
        cost: (label?.cost ?? 0) + (label ? gapCost(gap, waiting, since) : lateStart),
        eaten: isMeal ? eaten | meals : eaten,
        covered: (label?.covered ?? 0) | (!isMeal && endMs - startMs >= 150 * 60000 ? meals : 0),
        lastMealMs:
          isMeal && meals
            ? startMs
            : (gap.breaks.at(-1)?.startMs ?? label?.lastMealMs ?? -Infinity),
        firstMs: Math.min(label?.firstMs ?? Infinity, startMs),
        waitingMs: (label?.waitingMs ?? 0) + (label ? gap.idleMs + waiting : 0),
        index: visit.i,
        startMs,
        breaks: settleBreaks(gap.breaks, waiting, input.midnight),
        from: label,
      });
    }
  }
  return next.length ? keepBest(next) : 'INSUFFICIENT_TRAVEL_TIME';
}

export function timeDay(input: Prepared, { order, active }: Sequence): Timeline | TimingFailure {
  const { day, visits, windows, midnight } = input;
  const lastWindowMs = windows[windows.length - 1].endMs;
  let labels: (Partial | null)[] = [null];
  let node: number | null | undefined;
  let previous: number | undefined;
  let travelMs = 0,
    fixedCost = 0;
  let atBase = day.startAnchor !== undefined,
    returned = day.endAnchor === undefined,
    barrier = false;
  // The place that fills the day, and whether the group still has it ahead.
  const outing = order.map((i) => visits[i]).find((o) => o.wholeDay);
  let outingAhead = outing !== undefined;
  const early = new Set<number>();
  const areasSeen = new Set<string>();
  let area: string | null = null;
  // Undefined: there is nowhere to come from. Null: the way there is unknown.
  function legTo(to: number | null): number | null | undefined {
    if (node === undefined) return undefined;
    const value = node === null || to === null ? undefined : day.matrix[node]?.[to]?.durationMs;
    return value != null && Number.isSafeInteger(value) && value >= 0 ? value : null;
  }
  const missingLeg = (to: number | null) =>
    (node == null || to === null ? undefined : day.matrix[node]?.[to]?.reason) ??
    'ROUTE_UNAVAILABLE';
  /** Driving away from home, or the whole leg when nobody said where home is. */
  function detour(from: number | null | undefined, to: number | null, leg: number): number {
    if (from == null || to === null || day.endAnchor === undefined) return leg;
    const home = (at: number) => day.matrix[at]?.[day.endAnchor!]?.durationMs ?? 0;
    return Math.min(leg, leg + home(to) - home(from));
  }
  function returnToBase(): TimingFailure | undefined {
    if (returned || previous === undefined) return;
    returned = true;
    const leg = legTo(day.endAnchor!);
    const required = active.size > 0;
    if (leg == null)
      return required ? { reason: missingLeg(day.endAnchor!), index: previous } : undefined;
    travelMs += leg;
    node = day.endAnchor;
    if (!required || !active.has(previous)) return;
    labels = labels.filter((l) => l === null || l.endMs + leg <= lastWindowMs);
    if (!labels.length) return { reason: 'END_ANCHOR_UNREACHABLE', index: previous };
  }

  for (const i of order) {
    const visit = visits[i];
    const { v } = visit;
    const placed = active.has(i);
    const fromBase = atBase && (placed || !v.interval || v.interval.endMs > windows[0].startMs);
    if (fromBase) {
      atBase = false;
      node = day.startAnchor;
    }
    if (!placed && v.interval && v.interval.startMs >= lastWindowMs) {
      const failure = returnToBase();
      if (failure) return failure;
    }
    if (!placed && !v.interval) {
      // Nobody knows when this activity ends, so nothing can be timed until the next fixed one.
      barrier = true;
      previous = i;
      if (v.node !== null) node = v.node;
      continue;
    }
    if (placed && barrier) return { reason: 'UNTIMED_CONTEXT_BARRIER', index: i };
    // A saved activity without a place says nothing about the road; go on from the last known stop.
    const leg = v.node === null ? undefined : legTo(v.node);
    const checked = placed || (previous !== undefined && active.has(previous));
    if (leg === null && checked) return { reason: missingLeg(v.node), index: i };
    travelMs += leg ?? 0;
    if (visit.area && visit.area !== area) {
      if (areasSeen.has(visit.area) && (leg ?? 0) >= FAR_MS) fixedCost += PLAN_COST.backAndForth;
      areasSeen.add(visit.area);
      area = visit.area;
    }
    const sameSpot = previous !== undefined && node !== undefined && node === v.node;
    const move =
      (leg ?? 0) + (previous === undefined || fromBase || sameSpot ? 0 : transferBuffer(leg ?? 0));
    const atOuting = outing !== undefined && outing.v.node === v.node;
    const delaysOuting = outingAhead && !atOuting && !visit.isMeal;
    let next: Partial[] | string;
    if (placed) {
      if (delaysOuting) early.add(i);
      if (!fromBase) fixedCost += longLegCost(detour(node, v.node, leg ?? 0));
      next = flexible(input, visit, labels, move, sameSpot && atOuting, fromBase, delaysOuting);
      fixedCost += visit.dateCost;
    } else next = saved(input, visit, labels, move, checked && !barrier);
    if (typeof next === 'string') return { reason: next, index: i };
    if (i === outing?.i) outingAhead = false;
    labels = next;
    barrier = false;
    previous = i;
    if (v.node !== null) node = v.node;
  }
  const failure = returnToBase();
  if (failure) return failure;

  let best: Partial | null = null,
    bestCost = Infinity;
  for (const label of labels) {
    if (!label) continue;
    let cost =
      label.cost +
      lateFinishCost(label.endMs - midnight - LATE) +
      longDayCost(label.endMs - label.firstMs);
    if (input.mealBreaks)
      for (const kind of mealsMissed(
        label.firstMs - midnight,
        label.endMs - midnight,
        label.eaten | label.covered,
      ))
        cost += kind === 'LUNCH' ? PLAN_COST.missedLunch : PLAN_COST.missedDinner;
    if (cost < bestCost) {
      best = label;
      bestCost = cost;
    }
  }
  const starts = new Map<number, number>();
  const breaks: MealBreak[] = [];
  const misfits: number[] = [];
  for (let label = best; label; label = label.from) {
    starts.set(label.index, label.startMs);
    breaks.unshift(...label.breaks);
    const visit = visits[label.index];
    if (active.has(label.index) && (outsideEstimate(visit, label.startMs) || early.has(visit.i)))
      misfits.push(label.index);
  }
  return {
    cost: (best ? bestCost : 0) + fixedCost + travelCost(travelMs),
    travelMs,
    waitingMs: best?.waitingMs ?? 0,
    starts,
    breaks,
    misfits,
  };
}
