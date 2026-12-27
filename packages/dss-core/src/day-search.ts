import { isTimed, timeDay, type Timeline } from './day-timing';
import { DSS_POLICY } from './index';
import type { Prepared, Sequence } from './prepare-day';
import type { SearchBudget } from './engine-types';

export interface Plan extends Sequence {
  timeline: Timeline;
  /** Timeline cost minus the value of every place in it, so a fuller day is cheaper. */
  cost: number;
}
/** Counts evaluations across every day of one search. The count, not the clock, normally ends it. */
export class SearchClock {
  evaluations = 0;
  stopReason = 'SEARCH_COMPLETED';
  private readonly deadline: number;
  private readonly limit: number;
  constructor(
    private readonly budget: SearchBudget = {},
    evaluations: number = DSS_POLICY.evaluations,
    searchMs: number = DSS_POLICY.searchMs,
  ) {
    this.deadline = Math.min(Date.now() + searchMs, budget.deadlineMs ?? Infinity);
    this.limit = Math.min(evaluations, budget.maxEvaluations ?? evaluations);
  }
  stopped(): boolean {
    if (this.budget.cancelled?.()) this.stopReason = 'CANCELLED';
    else if (Date.now() >= this.deadline) this.stopReason = 'DEADLINE_EXCEEDED';
    else if (this.evaluations >= this.limit) this.stopReason = 'EVALUATION_LIMIT';
    return this.stopReason !== 'SEARCH_COMPLETED';
  }
}

/** Never carries a visit across a kept activity without a time. */
function respectsBarriers(input: Prepared, order: readonly number[]) {
  let smallestAllowed = -1,
    largestSeen = -1;
  for (const i of order) {
    if (i < smallestAllowed) return false;
    const { v } = input.visits[i];
    if (!v.requested && !v.interval) {
      if (largestSeen > i) return false;
      smallestAllowed = i;
    }
    largestSeen = Math.max(i, largestSeen);
  }
  return true;
}
/** Cheaper first, then less driving, then closer to the order the user has. */
export function comparePlans(a: Plan, b: Plan): number {
  if (a.cost !== b.cost) return a.cost - b.cost;
  if (a.timeline.travelMs !== b.timeline.travelMs) return a.timeline.travelMs - b.timeline.travelMs;
  for (let i = 0; i < Math.min(a.order.length, b.order.length); i++)
    if (a.order[i] !== b.order[i]) return a.order[i] - b.order[i];
  return b.order.length - a.order.length;
}
export const better = (a: Plan | undefined, b: Plan | undefined) =>
  a && (!b || comparePlans(a, b) < 0) ? a : b;

/** Moves within one day. `accepts` can refuse a day that is possible but not sensible. */
export class DaySearch {
  private readonly known = new Map<string, Plan | undefined>();
  constructor(
    readonly input: Prepared,
    private readonly clock: SearchClock,
    private readonly accepts: (timeline: Timeline) => boolean = () => true,
  ) {}

  /** The day with nothing scheduled yet. Saved activities alone never fail. */
  start({ order, active }: Sequence): Plan {
    return this.plan(order, active, timeDay(this.input, { order, active }) as Timeline);
  }
  private plan(order: readonly number[], active: ReadonlySet<number>, timeline: Timeline): Plan {
    let cost = timeline.cost;
    for (const i of active) cost -= this.input.visits[i].dropCost;
    return { order, active, timeline, cost };
  }
  attempt(order: readonly number[], active: ReadonlySet<number>): Plan | undefined {
    // The same day comes up again and again while places move around.
    const key = order.map((i) => (active.has(i) ? i : `=${i}`)).join();
    if (this.known.has(key)) return this.known.get(key);
    if (this.clock.stopped()) return undefined;
    this.clock.evaluations++;
    const plan = this.evaluate(order, active);
    this.known.set(key, plan);
    return plan;
  }
  private evaluate(order: readonly number[], active: ReadonlySet<number>): Plan | undefined {
    if (this.input.hasBarrier && !respectsBarriers(this.input, order)) return undefined;
    const timeline = timeDay(this.input, { order, active });
    return isTimed(timeline) && this.accepts(timeline)
      ? this.plan(order, active, timeline)
      : undefined;
  }
  /** The best position for one more visit. */
  insert(plan: Sequence, id: number): Plan | undefined {
    const rest = plan.order.filter((i) => i !== id);
    const active = new Set([...plan.active, id]);
    let best: Plan | undefined;
    for (let gap = 0; gap <= rest.length; gap++)
      best = better(this.attempt([...rest.slice(0, gap), id, ...rest.slice(gap)], active), best);
    return best;
  }
  remove(plan: Sequence, id: number): Plan | undefined {
    const active = new Set(plan.active);
    active.delete(id);
    return this.attempt(
      plan.order.filter((i) => i !== id),
      active,
    );
  }
  /** Adds places one by one, in the given order, where each of them improves the day. */
  build(from: Plan, ids: readonly number[]): Plan {
    let plan = from;
    for (const id of ids) if (!plan.active.has(id)) plan = better(this.insert(plan, id), plan)!;
    return plan;
  }
  /** Adds the place that improves the day most, until none does. */
  buildGreedily(from: Plan, ids: readonly number[]): Plan {
    let plan = from;
    for (;;) {
      let next = plan;
      for (const id of ids) if (!plan.active.has(id)) next = better(this.insert(plan, id), next)!;
      if (next === plan || this.clock.stopped()) return next;
      plan = next;
    }
  }
  improve(from: Plan, ids: readonly number[]): Plan {
    let plan = from;
    while (!this.clock.stopped()) {
      const next = this.bestNeighbour(plan, ids);
      if (next === plan) break;
      plan = next;
    }
    return plan;
  }
  private bestNeighbour(plan: Plan, ids: readonly number[]): Plan {
    const { order, active } = plan;
    let next = plan;
    const consider = (moved: readonly number[]) => {
      next = better(this.attempt(moved, active), next)!;
    };
    for (let i = 0; i < order.length; i++) {
      if (!active.has(order[i])) continue;
      for (let size = 1; size <= 3 && i + size <= order.length; size++) {
        const block = order.slice(i, i + size);
        if (!block.every((id) => active.has(id))) break;
        const rest = [...order.slice(0, i), ...order.slice(i + size)];
        for (let gap = 0; gap <= rest.length; gap++) {
          const [head, tail] = [rest.slice(0, gap), rest.slice(gap)];
          if (gap !== i) consider([...head, ...block, ...tail]);
          if (size > 1) consider([...head, ...[...block].reverse(), ...tail]);
        }
      }
      for (let j = i + 1; j < order.length; j++) {
        if (!active.has(order[j])) continue;
        const swapped = [...order];
        [swapped[i], swapped[j]] = [order[j], order[i]];
        consider(swapped);
      }
    }
    const missing = ids.filter((id) => !active.has(id));
    for (const id of missing) next = better(this.insert(plan, id), next)!;
    if (next === plan && missing.length)
      // The day is full: see whether leaving out one visit makes room for a better one.
      for (const out of active) {
        const smaller = this.remove(plan, out);
        if (smaller) next = better(this.build(smaller, [...missing, out]), next)!;
      }
    return next;
  }
}
