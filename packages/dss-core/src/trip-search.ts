import { dayLimit, dayLoad, fitsPace, loadCost } from './day-load';
import { DaySearch, type Plan, type SearchClock } from './day-search';
import type { Pace } from './planner-contract';
import { baseSequence, type Prepared } from './prepare-day';

const minutes = (n: number) => n * 60;
/** Going back to an area on another day. Around the hotel that is natural, further out it is not. */
const SPLIT_AREA_COST = { near: minutes(10), far: minutes(150) };
const NEAR_MS = 12 * 60000;
/** Two places behind one gate are one outing. */
const SPLIT_PIN_COST = minutes(240);
/** A longer drive in the middle of a day leads to another outing, not to a stop on the way. */
const OTHER_OUTING_MS = 70 * 60000;
/** Per minute that a day has more driving than visiting. Two hours at a beach is not worth four. */
const THIN_OUTING_COST = 30;
/** Per minute that a day ends before three in the afternoon. */
const IDLE_AFTERNOON_COST = 0.6;
const AFTERNOON_MS = 15 * 3600000;
const SHAKES = 60;
const ACCEPTED_LOSS = minutes(120);

/** Small deterministic number sequence between 0 and 1 (mulberry32). */
function sequence(seed: number) {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
/** One plan per day. Loose places are numbered 0..n-1, whatever the day. */
type Trip = readonly Plan[];

/** Spreads loose places over days. A place in no day of the result is left out. */
export class TripSearch {
  private readonly searches: readonly DaySearch[];
  private readonly limits;
  private readonly start: Trip;
  private readonly near: ReadonlySet<string | null>;

  constructor(
    /** Each day holds its own visits first, then every loose place. */
    private readonly days: readonly Prepared[],
    /** How many visits of its own each day has. */
    private readonly own: readonly number[],
    private readonly places: readonly number[],
    private readonly clock: SearchClock,
    pace: Pace,
    /** The base, or the most central place when there is none. */
    private readonly reference: number | undefined,
  ) {
    this.searches = days.map(
      (day, d) =>
        // Loose places are only worth a sensible hour; a day's own visits keep the usual tolerance.
        new DaySearch(day, clock, ({ misfits }) => misfits.every((i) => i < own[d])),
    );
    this.limits = days.map(({ windows }) =>
      dayLimit(
        pace,
        windows.reduce((sum, w) => sum + w.endMs - w.startMs, 0),
      ),
    );
    this.near = new Set(
      days[0].visits
        .filter(({ v }) => {
          if (reference === undefined || v.node === null) return false;
          return (days[0].day.matrix[reference]?.[v.node]?.durationMs ?? Infinity) <= NEAR_MS;
        })
        .map(({ area }) => area),
    );
    this.start = days.map((day, d) => {
      const mine = day.visits.filter((o) => o.i < own[d] && o.eligible).map((o) => o.i);
      const empty = this.searches[d].start(baseSequence(day, new Set()));
      return this.searches[d].improve(this.searches[d].build(empty, mine), mine);
    });
  }

  best(): Trip {
    return this.shake(this.settle(this.fill(this.start)));
  }
  /** Loose places of one day, in visiting order. */
  placesOf(d: number, { order, active }: Plan): number[] {
    return order.filter((i) => i >= this.own[d] && active.has(i)).map((i) => i - this.own[d]);
  }

  private visit(d: number, p: number) {
    return this.days[d].visits[this.own[d] + p];
  }
  private worth(p: number) {
    return this.visit(0, p).dropCost;
  }
  private cost(trip: Trip): number {
    let cost = 0;
    const areas = new Map<string, Set<number>>(),
      pins = new Map<number, Set<number>>();
    const note = <K>(map: Map<K, Set<number>>, key: K, d: number) => {
      const seen = map.get(key);
      if (seen) seen.add(d);
      else map.set(key, new Set([d]));
    };
    for (const [d, plan] of trip.entries()) {
      cost += plan.cost;
      const visits = plan.order.map((i) => this.days[d].visits[i]);
      cost += loadCost(dayLoad(visits), this.limits[d].load);
      cost += this.thinOutingCost(d, plan) + this.idleAfternoonCost(d, plan);
      for (const p of this.placesOf(d, plan)) {
        const { area, v } = this.visit(d, p);
        if (area) note(areas, area, d);
        note(pins, v.node!, d);
      }
    }
    for (const [area, seen] of areas)
      cost += (seen.size - 1) * SPLIT_AREA_COST[this.near.has(area) ? 'near' : 'far'];
    for (const seen of pins.values()) cost += (seen.size - 1) * SPLIT_PIN_COST;
    return cost;
  }
  /** One stop before breakfast is over does not make a day while other days are full. */
  private idleAfternoonCost(d: number, { order, timeline }: Plan): number {
    const { windows, midnight, visits } = this.days[d];
    const until = Math.min(midnight + AFTERNOON_MS, windows[windows.length - 1].endMs);
    const ends = order.map((i) => (timeline.starts.get(i) ?? 0) + visits[i].durationMs);
    const left = until - Math.max(windows[0].startMs, ...ends);
    return Math.round(Math.max(0, left / 1000) * IDLE_AFTERNOON_COST);
  }
  private thinOutingCost(d: number, { order, timeline }: Plan): number {
    const { day, visits } = this.days[d];
    const stops = order.map((i) => visits[i]).filter((o) => o.v.node !== null);
    if (!stops.length || this.reference === undefined) return 0;
    const leg = (from: number, to: number) => day.matrix[from]?.[to]?.durationMs ?? 0;
    // Without a base the way out and back is not in the timeline, but someone still drives it.
    const outing =
      day.startAnchor === undefined
        ? leg(this.reference, stops[0].v.node!) + leg(stops.at(-1)!.v.node!, this.reference)
        : 0;
    const stayMs = stops.reduce((sum, o) => sum + o.durationMs, 0);
    return Math.max(0, (timeline.travelMs + outing - stayMs) / 1000) * THIN_OUTING_COST;
  }
  private place(d: number, plan: Plan, p: number): Plan | undefined {
    const visit = this.visit(d, p);
    if (plan.active.has(visit.i)) return undefined;
    const there = plan.order.map((i) => this.days[d].visits[i]);
    // The first visit always fits: a short day may still hold one long one. So does a meal, which
    // people have anyway; the meal times themselves limit how many there are.
    if (there.length && !visit.isMeal && !fitsPace([...there, visit], visit, this.limits[d]))
      return undefined;
    const next = this.searches[d].insert(plan, visit.i);
    return next && this.staysTogether(d, next) ? next : undefined;
  }
  /** False when the group would leave one part of the region for another in the middle of a day. */
  private staysTogether(d: number, { order }: Plan): boolean {
    const { matrix, endAnchor: home } = this.days[d].day;
    const legMs = (from: number, to: number) => matrix[from]?.[to]?.durationMs ?? 0;
    const nodes = order.flatMap((i) => this.days[d].visits[i].v.node ?? []);
    return nodes.every((to, k) => {
      const from = nodes[k - 1];
      if (from === undefined) return true;
      const leg = legMs(from, to);
      // On the way back to a known base only the extra drive counts.
      const extra = home === undefined ? leg : leg + legMs(to, home) - legMs(from, home);
      return Math.min(leg, extra) <= OTHER_OUTING_MS;
    });
  }
  private without(d: number, plan: Plan, p: number): Plan | undefined {
    return this.searches[d].remove(plan, this.own[d] + p);
  }
  private replace(trip: Trip, d: number, plan: Plan): Trip {
    return trip.map((old, i) => (i === d ? plan : old));
  }
  private dayOf(trip: Trip, p: number): number {
    return trip.findIndex((plan, d) => plan.active.has(this.own[d] + p));
  }

  /** Most valuable places first; among those, the one with the least choice of days. */
  private fill(from: Trip, worth = (p: number) => this.worth(p)): Trip {
    let trip = from;
    let loose = this.places.filter((p) => this.dayOf(trip, p) < 0);
    while (loose.length && !this.clock.stopped()) {
      const top = Math.max(...loose.map(worth));
      const now = this.cost(trip);
      const hopeless = new Set<number>();
      let choice: { p: number; regret: number; trip: Trip } | undefined;
      for (const p of loose.filter((q) => worth(q) === top)) {
        const options = trip
          .flatMap((plan, d) => {
            const next = this.place(d, plan, p);
            const changed = next && this.replace(trip, d, next);
            return changed ? [{ trip: changed, cost: this.cost(changed) }] : [];
          })
          .filter((o) => o.cost < now)
          .sort((a, b) => a.cost - b.cost);
        if (!options.length) {
          hopeless.add(p);
          continue;
        }
        // Long visits go first when nothing else decides, because they are hardest to fit later.
        const regret =
          (options[1]?.cost ?? now) - options[0].cost + this.visit(0, p).durationMs / 1000;
        if (!choice || regret > choice.regret) choice = { p, regret, trip: options[0].trip };
      }
      if (choice) trip = choice.trip;
      loose = loose.filter((p) => p !== choice?.p && !hopeless.has(p));
    }
    return trip;
  }
  /** Moves single places, then pairs, then whole days, until nothing makes the trip better. */
  private settle(from: Trip): Trip {
    let trip = from;
    while (!this.clock.stopped()) {
      const before = trip;
      trip = this.moveOne(trip);
      if (trip === before) trip = this.swapTwo(trip);
      if (trip === before) trip = this.swapDays(trip);
      if (trip === before) break;
    }
    return trip.map((plan, d) => this.searches[d].improve(plan, [...plan.active]));
  }
  private moveOne(from: Trip): Trip {
    let trip = from,
      cost = this.cost(from);
    for (const p of this.places) {
      const home = this.dayOf(trip, p);
      const rest = home < 0 ? undefined : this.without(home, trip[home], p);
      if (home >= 0 && !rest) continue;
      const lighter = rest ? this.replace(trip, home, rest) : trip;
      for (const [d, plan] of lighter.entries()) {
        const options = [this.place(d, plan, p)];
        // A full day may give up a place that is worth less.
        if (home < 0)
          for (const q of this.placesOf(d, plan)) {
            const freed = this.worth(q) < this.worth(p) ? this.without(d, plan, q) : undefined;
            options.push(freed && this.place(d, freed, p));
          }
        for (const next of options) {
          if (!next) continue;
          const changed = this.replace(lighter, d, next);
          const changedCost = this.cost(changed);
          if (changedCost < cost) {
            trip = changed;
            cost = changedCost;
          }
        }
      }
    }
    return trip;
  }
  private swapTwo(trip: Trip): Trip {
    const cost = this.cost(trip);
    for (let d = 0; d < trip.length; d++)
      for (let e = d + 1; e < trip.length; e++)
        for (const p of this.placesOf(d, trip[d]))
          for (const q of this.placesOf(e, trip[e])) {
            const [one, two] = [this.without(d, trip[d], p), this.without(e, trip[e], q)];
            const first = one && this.place(d, one, q);
            const second = first && two && this.place(e, two, p);
            if (!second) continue;
            const changed = this.replace(this.replace(trip, d, first), e, second);
            if (this.cost(changed) < cost) return changed;
          }
    return trip;
  }
  /** The same outing can suit another weekday better. */
  private swapDays(trip: Trip): Trip {
    const cost = this.cost(trip);
    const move = (from: number, to: number) =>
      this.placesOf(from, trip[from]).reduce(
        (plan, p) => this.place(to, plan, p) ?? plan,
        this.start[to],
      );
    for (let d = 0; d < trip.length; d++)
      for (let e = d + 1; e < trip.length; e++) {
        const changed = this.fill(this.replace(this.replace(trip, d, move(e, d)), e, move(d, e)));
        if (this.cost(changed) < cost) return changed;
      }
    return trip;
  }
  /**
   * Step-by-step changes get stuck when the good trip groups the places differently. So clear one
   * or two days, or one area, refill them in another order, and keep the result when it is better.
   * The sequence is fixed, so the same trip always gets the same answer.
   */
  private shake(from: Trip): Trip {
    const { places, days } = this;
    let best = from,
      bestCost = this.cost(from),
      current = from,
      currentCost = bestCost;
    const random = sequence(1);
    const pick = (n: number) => Math.floor(random() * n);
    for (let round = 0; round < SHAKES && places.length > 1 && !this.clock.stopped(); round++) {
      const cleared = new Set([pick(days.length), pick(days.length)]);
      const { area } = this.visit(0, places[pick(places.length)]);
      const byArea = round % 3 === 2 && area !== null;
      const lighter = current.map((plan, d) =>
        this.placesOf(d, plan)
          .filter((p) => (byArea ? this.visit(d, p).area === area : cleared.has(d)))
          .reduce((rest, p) => this.without(d, rest, p) ?? rest, plan),
      );
      const order = new Map(places.map((p) => [p, this.worth(p) * (0.4 + random())]));
      const next = this.settle(this.fill(lighter, (p) => order.get(p)!));
      const cost = this.cost(next);
      // Early on a slightly worse trip is a fair starting point for a better one.
      if (cost < currentCost + ACCEPTED_LOSS * (1 - round / SHAKES)) {
        current = next;
        currentCost = cost;
      }
      if (cost < bestCost) {
        best = next;
        bestCost = cost;
      }
    }
    return best;
  }
}
