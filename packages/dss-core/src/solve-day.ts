import type { EngineDay, SearchBudget, SearchResult } from './engine-types';
import { better, DaySearch, SearchClock, type Plan } from './day-search';
import { isTimed, timeDay } from './day-timing';
import { evaluate } from './evaluate-day';
import { baseSequence, inTimeOrder, prepareDay, type Prepared } from './prepare-day';
import { renderDay } from './render-day';

/** Orders and times the visits of one day. The same input always gives the same day. */
export function solveRouteDay(day: EngineDay, budget: SearchBudget = {}): SearchResult {
  const clock = new SearchClock(budget);
  const input = prepareDay(day);
  const reasons = new Map<number, string>();
  const candidates = routable(input, reasons);
  const search = new DaySearch(input, clock);
  const idealStart = (i: number) => input.visits[i].startTargets[0] ?? Infinity;
  const byValue = [...candidates].sort(
    (a, b) => input.visits[b].dropCost - input.visits[a].dropCost || a - b,
  );
  const byTime = [...candidates].sort((a, b) => idealStart(a) - idealStart(b) || a - b);
  /** `reserved` holds movable activities that keep their old time unless they get a new one. */
  function bestDay(reserved: ReadonlySet<number>): Plan {
    const empty = search.start(baseSequence(input, reserved));
    const kept = new Set(empty.order);
    const all = new Set(candidates);
    const replay = input.visits.filter((o) => all.has(o.i) || kept.has(o.i)).map((o) => o.i);
    let best = better(search.attempt(inTimeOrder(input, replay, all), all), empty)!;
    if (best !== empty) best = search.improve(best, candidates);
    for (const build of [
      () => search.build(empty, byValue),
      () => search.build(empty, byTime),
      () => search.buildGreedily(empty, candidates),
    ]) {
      if (clock.stopped()) break;
      best = better(search.improve(build(), candidates), best)!;
    }
    return best;
  }

  // An old time only has to stay free when its activity finds no better place.
  const reserved = new Set<number>();
  let plan = bestDay(reserved);
  for (;;) {
    const waiting = candidates.filter(
      (i) => input.visits[i].v.interval && !plan.active.has(i) && !reserved.has(i),
    );
    if (!waiting.length) break;
    for (const i of waiting) reserved.add(i);
    plan = bestDay(reserved);
  }
  const { stopReason, evaluations } = clock;
  for (const id of candidates)
    if (!plan.active.has(id))
      reasons.set(
        id,
        stopReason === 'SEARCH_COMPLETED'
          ? whyLeftOut(input, id)
          : 'NOT_SELECTED_WITHIN_SEARCH_BUDGET',
      );
  return {
    ...renderDay(input, evaluate(input, plan), reasons),
    stopReason,
    travelMs: plan.timeline.travelMs,
    waitingMs: plan.timeline.waitingMs,
    evaluations,
  };
}

/**
 * Leaves out places that no road connects to any other stop, so that they cannot take the day for
 * themselves. When nothing is connected, every place still gets its chance alone.
 */
export function routable(input: Prepared, reasons: Map<number, string>): number[] {
  const { visits, day } = input;
  const eligible = visits.filter((o) => o.eligible).map((o) => o.i);
  const nodeOf = (i: number) => visits[i].v.node!;
  const connected = (a: number, b: number) =>
    day.matrix[a]?.[b]?.durationMs != null || day.matrix[b]?.[a]?.durationMs != null;
  const others = [
    ...visits.filter((o) => o.eligible || o.v.interval).map((o) => o.v.node),
    day.startAnchor,
    day.endAnchor,
  ].filter((n): n is number => n != null && n >= 0);
  const linked = eligible.filter((i) =>
    others.some((node) => node !== nodeOf(i) && connected(nodeOf(i), node)),
  );
  if (!linked.length) return eligible;
  const nodes = new Set(linked.map(nodeOf));
  return eligible.filter((i) => {
    if (nodes.has(nodeOf(i))) return true;
    const other = nodeOf(linked[0]);
    reasons.set(
      i,
      day.matrix[other]?.[nodeOf(i)]?.reason ??
        day.matrix[nodeOf(i)]?.[other]?.reason ??
        'ROUTE_UNAVAILABLE',
    );
    return false;
  });
}
/** The place's own problem if it cannot even be visited alone, otherwise a day that is full. */
function whyLeftOut(input: Prepared, id: number): string {
  const base = baseSequence(input, new Set());
  const order = base.order.filter((i) => i !== id);
  let own: string | undefined;
  for (let gap = 0; gap <= order.length; gap++) {
    const seq = [...order.slice(0, gap), id, ...order.slice(gap)];
    const timing = timeDay(input, { order: seq, active: new Set([id]) });
    if (isTimed(timing)) return 'NO_FEASIBLE_INSERTION_FOUND';
    if (timing.index === id) own = timing.reason;
    else own ??= 'NO_AVAILABLE_WINDOW';
  }
  return own!;
}
