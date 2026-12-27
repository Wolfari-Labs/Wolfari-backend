import type { Evaluation } from './evaluate-day';
import type { TimeRange } from './engine-types';
import type { VisitExplanation, VisitReason } from './planner-contract';
import type { Prepared } from './prepare-day';

const HOUR = 3600000;
const MIDDAY = 14 * HOUR;
const EVENING = 18 * HOUR;
const localTime = (ms: number) => new Date(ms + 7 * HOUR).toISOString().slice(11, 16);

/** Reasons are facts about the finished day, in the order clients should show them. */
export function explainVisit(input: Prepared, day: Evaluation, i: number): VisitExplanation {
  const { visits, day: request, windows, midnight } = input;
  const visit = visits[i];
  const { startMs, endMs } = day.timed.get(i)!.interval;
  const located = day.seq.order.filter((j) => day.timed.has(j) && visits[j].v.node !== null);
  const previous = visits[located[located.indexOf(i) - 1]];
  const from = previous?.v.node ?? request.startAnchor;
  const leg =
    from === undefined || from === null || visit.v.node === null
      ? undefined
      : request.matrix[from]?.[visit.v.node];
  const known = leg?.durationMs != null && leg.distanceM != null;
  const open = openInterval(visit.hours.periods, startMs, endMs);
  const reasons: VisitReason[] = [];
  const add = (reason: VisitReason, when: boolean) => when && reasons.push(reason);
  const kept = !day.seq.active.has(i);
  add('FIXED', kept);
  if (!kept) {
    add(
      'OPENS_LATE',
      open !== null &&
        open.startMs - windows[0].startMs >= 3 * HOUR &&
        startMs - open.startMs <= 2 * HOUR,
    );
    // Closing time explains a visit when it leaves little choice, not when the place opened just now.
    add(
      'CLOSES_EARLY',
      open !== null &&
        !reasons.includes('OPENS_LATE') &&
        (open.endMs - midnight <= MIDDAY ||
          (open.endMs - midnight <= EVENING && open.endMs - endMs <= HOUR / 2)),
    );
    add(
      'BEST_TIME',
      visit.goodTimes.some((good) => {
        const overlap = Math.min(endMs, good.endMs) - Math.max(startMs, good.startMs);
        return overlap >= 0.9 * Math.min(endMs - startMs, good.endMs - good.startMs);
      }),
    );
    add('MEAL_TIME', visit.isMeal);
    add('WHOLE_DAY', visit.wholeDay);
    add('SAME_AREA', visit.area !== null && visit.area === previous?.area);
    add('NEAR_PREVIOUS', previous !== undefined && known && leg.durationMs! <= HOUR / 6);
  }
  return {
    reasons,
    travel_from_previous: known
      ? {
          minutes: Math.ceil(leg.durationMs! / 60000),
          km: Math.round(leg.distanceM! / 100) / 10,
        }
      : null,
    open: open && { start: localTime(open.startMs), end: localTime(open.endMs) },
  };
}
/** The recorded opening interval that holds the visit, or null when open round the clock. */
function openInterval(
  periods: readonly TimeRange[] | null,
  startMs: number,
  endMs: number,
): TimeRange | null {
  const open = periods?.find((p) => p.startMs <= startMs && endMs <= p.endMs);
  return open && open.endMs - open.startMs < 24 * HOUR ? open : null;
}
