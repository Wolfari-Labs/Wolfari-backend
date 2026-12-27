import { travelOf, planQuality, totalQuality, type QualityStop } from './plan-quality';
import type { PlanQuality } from './planner-contract';
import type { Prepared } from './prepare-day';

const stopOf = (day: Prepared, i: number, startMs: number, endMs: number): QualityStop => ({
  interval: { startMs, endMs },
  node: day.visits[i].v.node,
  open: day.visits[i].hours.periods ?? day.visits[i].hours.preferredPeriods ?? null,
});
const measure = (days: readonly Prepared[], stops: readonly QualityStop[][]) =>
  totalQuality(
    days.map(({ day }, d) =>
      planQuality(
        [{ stops: stops[d], startAnchor: day.startAnchor, endAnchor: day.endAnchor }],
        day.matrix,
      ),
    ),
  );

/** The times saved now, on the chosen days. Places without a time yet are only in the new plan. */
export function currentPlan(days: readonly Prepared[], saved: readonly number[]): PlanQuality {
  return measure(
    days,
    days.map((day, d) =>
      day.visits
        .slice(0, saved[d])
        .flatMap(({ i, v }) =>
          v.interval ? [stopOf(day, i, v.interval.startMs, v.interval.endMs)] : [],
        ),
    ),
  );
}
/**
 * The same visits as the new plan, back to back in the order they were added, filling one day after
 * another. What no longer fits runs past the end of the last day instead of being left out, because
 * a shorter list would look like a shorter drive.
 */
export function savedOrder(
  days: readonly Prepared[],
  /** How many visits of each day were there before; the loose places come after them. */
  saved: readonly number[],
  loose: readonly number[],
): PlanQuality {
  const queue = [...loose];
  const stops = days.map((day, d) => {
    const { matrix, startAnchor, endAnchor } = day.day;
    const lastMs = day.windows[day.windows.length - 1].endMs;
    const isLast = d === days.length - 1;
    const timed: QualityStop[] = [];
    let clock = day.windows[0].startMs,
      node = startAnchor;
    const drive = (to: number | null | undefined) => travelOf([node, to], matrix).durationMs;
    const own = day.visits.slice(0, saved[d]);
    const appointments = own
      .flatMap(({ i, v }) => (v.interval ? [{ i, ...v.interval }] : []))
      .sort((a, b) => a.startMs - b.startMs);
    const keep = (i: number, startMs: number, endMs: number) => {
      timed.push(stopOf(day, i, startMs, endMs));
      clock = Math.max(clock, endMs);
      node = day.visits[i].v.node ?? node;
    };
    const visit = (i: number, mayStay: boolean): boolean => {
      const { durationMs, v } = day.visits[i];
      for (;;) {
        const startMs = clock + drive(v.node),
          endMs = startMs + durationMs;
        const next = appointments[0];
        if (next && next.startMs < endMs) {
          appointments.shift();
          keep(next.i, next.startMs, next.endMs);
          continue;
        }
        const homeMs = v.node === null ? 0 : travelOf([v.node, endAnchor], matrix).durationMs;
        if (!mayStay && endMs + homeMs > lastMs) return false;
        keep(i, startMs, endMs);
        return true;
      }
    };
    for (const { i, v, eligible } of own) if (!v.interval && eligible) visit(i, true);
    while (queue.length && visit(saved[d] + queue[0], isLast || !timed.length)) queue.shift();
    for (const { i, startMs, endMs } of appointments) keep(i, startMs, endMs);
    return timed;
  });
  return measure(days, stops);
}
