import { SearchClock } from './day-search';
import { isTimed, timeDay } from './day-timing';
import { occurrenceId } from './engine-types';
import type { EngineDay, EngineVisit, SearchBudget } from './engine-types';
import { DSS_POLICY } from './index';
import { currentPlan, savedOrder } from './plan-baseline';
import type { Pace, PlanQuality, PlanSummary, UnassignedReason } from './planner-contract';
import { prepareVisits } from './prepare-day';
import { solveRouteDay } from './solve-day';
import { TripSearch } from './trip-search';

/**
 * Chooses the day of every loose place. Days are timed with the same rules as an ordinary preview,
 * so a place goes where the whole day works: roads, opening days, good hours, meals and pace.
 */
export interface AssignInput {
  /** Each with the activities it already has. All days share the nodes of `matrix`. */
  days: readonly Omit<EngineDay, 'matrix'>[];
  /** In the order the places were added. */
  pool: readonly EngineVisit[];
  matrix: EngineDay['matrix'];
  pace: Pace;
  baseline: PlanSummary['baseline'];
  /** Ids of saved activities in list order, which an ordinary preview keeps. */
  savedOrder: readonly string[];
}
export interface AssignOutput {
  /** Occurrence ids of every requested visit, in the order a preview should receive them. */
  days: readonly { date: string; requested: readonly string[]; areas: readonly string[] }[];
  unassigned: readonly { id: string; reason: UnassignedReason }[];
  before: PlanQuality;
  evaluations: number;
  stopReason: string;
}
const HOUR = 3600000;
/** Further than this from the base is another trip, not a day out. */
const TOO_FAR_MS = 2.5 * HOUR;
const FAR_MS = HOUR;

export function assignDays(input: AssignInput, budget: SearchBudget = {}): AssignOutput {
  const { pool, matrix, pace } = input;
  const days = input.days.map((day) =>
    prepareVisits({ ...day, matrix, visits: [...day.visits, ...pool] }),
  );
  const own = input.days.map((day) => day.visits.length);
  const visit = (d: number, p: number) => days[d].visits[own[d] + p];
  const ids = pool.map(occurrenceId);

  const reference = referenceNode(input);
  const refused = new Map<number, UnassignedReason>();
  for (const [p, place] of pool.entries()) {
    const reason = cannotVisit(place, input, reference);
    if (reason) refused.set(p, reason);
  }
  const usable = [...pool.keys()].filter((p) => !refused.has(p) && visit(0, p).eligible);
  const clock = new SearchClock(budget, DSS_POLICY.tripEvaluations, DSS_POLICY.tripSearchMs);
  const search = new TripSearch(days, own, usable, clock, pace, reference);
  const chosen = search.best().map((plan, d) => confirm(d, search.placesOf(d, plan)));
  const kept = new Set(chosen.flatMap((day) => day.places));

  /** Solves the day exactly as the preview will, and lets go of anything that does not hold. */
  function confirm(d: number, places: readonly number[]) {
    const rank = new Map(input.savedOrder.map((id, i) => [id, i]));
    const rankOf = (v: EngineVisit) => rank.get(occurrenceId(v)) ?? Infinity;
    const all = [...input.days[d].visits, ...places.map((p) => pool[p])];
    const visits = [
      ...all.filter((v) => v.identity.activity_id).sort((a, b) => rankOf(a) - rankOf(b)),
      ...all.filter((v) => !v.identity.activity_id),
    ];
    const { result } = solveRouteDay({ ...input.days[d], matrix, visits }, budget);
    const lost = new Set(
      result.outcomes
        .filter((o) => o.status === 'UNPLACED')
        .map((o) => o.activity_id ?? o.candidate_visit_id),
    );
    const holds = places.filter((p) => !lost.has(ids[p]));
    if (holds.length < places.length) return confirm(d, holds);
    const position = new Map(result.ordered_occurrence_ids.map((id, i) => [id, i]));
    const requested = visits.filter((v) => v.requested).map(occurrenceId);
    return {
      places,
      requested: requested.sort(
        (a, b) => (position.get(a) ?? Infinity) - (position.get(b) ?? Infinity),
      ),
    };
  }
  const driveMs = (p: number) => matrix[reference!]?.[pool[p].node!]?.durationMs ?? 0;
  function whyLeftOut(p: number): UnassignedReason {
    if (days.every((_, d) => visit(d, p).outOfSeason)) return 'OUT_OF_SEASON';
    const closed = days.every((day, d) => {
      const { i } = visit(d, p);
      const alone = timeDay(day, { order: [i], active: new Set([i]) });
      return isTimed(alone) ? alone.misfits.length > 0 : CLOSED.has(alone.reason);
    });
    if (closed) return 'CLOSED_ON_THESE_DAYS';
    // It would have needed a day of its own, and every day already goes somewhere else.
    return driveMs(p) > FAR_MS ? 'TOO_FAR' : 'DAYS_FULL';
  }

  return {
    days: chosen.map(({ places, requested }, d) => ({
      date: input.days[d].date,
      requested,
      areas: [...new Set(places.flatMap((p) => visit(d, p).area ?? []))],
    })),
    unassigned: ids.flatMap((id, p) =>
      kept.has(p) ? [] : [{ id, reason: refused.get(p) ?? whyLeftOut(p) }],
    ),
    before:
      input.baseline === 'CURRENT_PLAN'
        ? currentPlan(days, own)
        : savedOrder(
            days,
            own,
            [...pool.keys()].filter((p) => kept.has(p)),
          ),
    evaluations: clock.evaluations,
    stopReason: clock.stopReason,
  };
}
const CLOSED = new Set([
  'CLOSED_FOR_DATE',
  'NO_OPEN_INTERVAL_LONG_ENOUGH',
  'LAST_ADMISSION_PASSED',
]);

/** Where distances are measured from: the base, or the most central place when there is none. */
function referenceNode({ matrix, days, pool }: AssignInput): number | undefined {
  const base = days[0].startAnchor;
  if (base !== undefined && base >= 0) return base;
  const nodes = [...new Set(pool.flatMap((v) => (v.unavailableReason ? [] : (v.node ?? []))))];
  const away = 5 * HOUR;
  const spread = (from: number) =>
    nodes.reduce((sum, to) => sum + Math.min(matrix[from]?.[to]?.durationMs ?? away, away), 0);
  return nodes.reduce<number | undefined>(
    (best, node) => (best === undefined || spread(node) < spread(best) ? node : best),
    undefined,
  );
}
function cannotVisit(
  { unavailableReason, node }: EngineVisit,
  { matrix }: AssignInput,
  reference: number | undefined,
): UnassignedReason | null {
  if (node === null || reference === undefined) return 'NEEDS_LOCATION';
  if (unavailableReason) return 'OUTSIDE_SUPPORTED_REGION';
  if (node === reference) return null;
  const there = matrix[reference]?.[node]?.durationMs,
    back = matrix[node]?.[reference]?.durationMs;
  if (there == null || back == null) return 'NO_ROAD_ACCESS';
  return Math.max(there, back) > TOO_FAR_MS ? 'TOO_FAR' : null;
}
