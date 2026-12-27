import type { EngineLeg, TimeRange } from './engine-types';
import type { PlanQuality } from './planner-contract';
import { overlaps } from './temporal';

/** One timed activity of a plan, in any order. Untimed activities are left out by the caller. */
export interface QualityStop {
  interval: TimeRange;
  /** Matrix index, or null when the activity has no usable location. */
  node: number | null;
  /** Opening intervals around that day. Null when open all day or unknown. */
  open: readonly TimeRange[] | null;
}
export interface QualityDay {
  stops: readonly QualityStop[];
  startAnchor?: number;
  endAnchor?: number;
}
type Matrix = readonly (readonly EngineLeg[])[];

/** Sum of legs in ms and metres. Unknown legs count as zero, so callers compare like with like. */
export function travelOf(nodes: readonly (number | null | undefined)[], matrix: Matrix) {
  let durationMs = 0,
    distanceM = 0,
    previous: number | undefined;
  for (const node of nodes) {
    if (node == null || node < 0) continue;
    const leg = previous === undefined ? undefined : matrix[previous]?.[node];
    durationMs += leg?.durationMs ?? 0;
    distanceM += leg?.distanceM ?? 0;
    previous = node;
  }
  return { durationMs, distanceM };
}

/**
 * Measures timed days the same way before and after a proposal. A visit is closed when no opening
 * interval holds all of it; a transfer is tight when the drive alone does not fit in the gap.
 */
export function planQuality(days: readonly QualityDay[], matrix: Matrix): PlanQuality {
  let durationMs = 0,
    distanceM = 0,
    closed_visits = 0,
    tight_transfers = 0,
    overlapping = 0;
  for (const { stops: unsorted, startAnchor, endAnchor } of days) {
    const stops = [...unsorted].sort(
      (a, b) => a.interval.startMs - b.interval.startMs || a.interval.endMs - b.interval.endMs,
    );
    if (!stops.length) continue;
    const travel = travelOf([startAnchor, ...stops.map((s) => s.node), endAnchor], matrix);
    durationMs += travel.durationMs;
    distanceM += travel.distanceM;
    for (const [i, stop] of stops.entries()) {
      const { startMs, endMs } = stop.interval;
      if (stop.open && !stop.open.some((o) => o.startMs <= startMs && endMs <= o.endMs))
        closed_visits++;
      for (const other of stops.slice(i + 1))
        if (overlaps(stop.interval, other.interval)) overlapping++;
      const next = stops[i + 1];
      if (!next || overlaps(stop.interval, next.interval)) continue;
      const leg = stop.node === null || next.node === null ? null : matrix[stop.node]?.[next.node];
      if (leg?.durationMs != null && endMs + leg.durationMs > next.interval.startMs)
        tight_transfers++;
    }
  }
  return {
    travel_minutes: Math.round(durationMs / 60000),
    travel_km: Math.round(distanceM / 100) / 10,
    closed_visits,
    tight_transfers,
    overlaps: overlapping,
  };
}
export function totalQuality(days: readonly PlanQuality[]): PlanQuality {
  const sum = (key: keyof PlanQuality) => days.reduce((n, day) => n + day[key], 0);
  return {
    travel_minutes: sum('travel_minutes'),
    travel_km: Math.round(sum('travel_km') * 10) / 10,
    closed_visits: sum('closed_visits'),
    tight_transfers: sum('tight_transfers'),
    overlaps: sum('overlaps'),
  };
}
