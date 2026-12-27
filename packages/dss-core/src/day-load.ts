import type { Pace } from './planner-contract';
import type { PreparedVisit } from './prepare-day';

/** How much of a day one visit takes up for the traveller, beyond the minutes on the clock. */
/** People eat anyway, so a meal is not a stop, whether it is a restaurant or a saved lunch break. */
const isStop = ({ isMeal, v }: PreparedVisit) => !isMeal && !v.isMeal && v.node !== null;
function visitLoad(visit: PreparedVisit): number {
  const { wholeDay, durationMs } = visit;
  if (wholeDay) return 3.4;
  return isStop(visit) ? 0.2 + durationMs / (120 * 60000) : 0;
}
/** What shares a gate with a place that fills the day is part of that outing. */
export function dayLoad(visits: readonly PreparedVisit[]): number {
  const outing = visits.find((o) => o.wholeDay);
  return visits.reduce(
    (sum, o) => sum + (outing && o !== outing && o.v.node === outing.v.node ? 0 : visitLoad(o)),
    0,
  );
}
interface DayLimit {
  load: number;
  /** Meals not counted. */
  stops: number;
}
const LIMIT: Readonly<Record<Pace, DayLimit>> = {
  RELAXED: { load: 3.6, stops: 4 },
  BALANCED: { load: 5.4, stops: 6 },
  PACKED: { load: 7.2, stops: 9 },
};
/** A half day on arrival or departure holds about half as much. */
export function dayLimit(pace: Pace, windowMs: number): DayLimit {
  const share = Math.min(1, Math.max(0.35, windowMs / (12 * 3600000)));
  return { load: LIMIT[pace].load * share, stops: Math.ceil(LIMIT[pace].stops * share) };
}
const LONG_MS = 150 * 60000;
/** One more short stop where the group already is costs less effort than going somewhere new. */
const SAME_AREA_ROOM: DayLimit = { load: 0.8, stops: 2 };
export function fitsPace(
  visits: readonly PreparedVisit[],
  added: PreparedVisit,
  limit: DayLimit,
): boolean {
  const nearby =
    added.area !== null &&
    added.durationMs <= 45 * 60000 &&
    visits.some((o) => o !== added && o.area === added.area);
  // A place that fills the day leaves no room for another long visit.
  const outing = visits.find((o) => o.wholeDay);
  if (outing && visits.some((o) => o.durationMs >= LONG_MS && o.v.node !== outing.v.node))
    return false;
  const room = nearby ? SAME_AREA_ROOM : { load: 0, stops: 0 };
  return (
    visits.filter(isStop).length <= limit.stops + room.stops &&
    dayLoad(visits) <= limit.load + room.load
  );
}
/** Grows faster than the load, so places spread over the days instead of filling the first ones. */
export const loadCost = (load: number, limit: number) => Math.round(400 * 60 * (load / limit) ** 2);
