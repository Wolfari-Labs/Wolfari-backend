/** Independent reference for small, fully specified directed-route fixtures.
 * Times are absolute milliseconds. Input windows already reflect the fixture's
 * explicit venue timezone. No production constraint or routing code is used.
 */
export type Interval = readonly [number, number];
type Visit = {
  id: string;
  node: number;
  duration: number;
  windows: readonly Interval[];
  fixed?: Interval;
  /** Persisted timed activity that continues to occupy this interval if unplaced. */
  reservation?: Interval;
  lastAdmission?: number;
};
export type Case = {
  visits: Visit[];
  window: Interval;
  routes: (number | null)[][];
  context?: { id: string; reservation?: Interval }[];
};
type Assignment = { id: string; start: number; end: number };
type Outcome = {
  activity_id?: string;
  candidate_visit_id?: string;
  status: string;
  timing?: { starts_at: string; ends_at: string; duration_minutes: number };
  reason?: string;
};

export function verifyDay(
  input: Case,
  actual: {
    outcomes: readonly Outcome[];
    ordered_occurrence_ids: readonly string[];
    counts: Record<string, number>;
  },
) {
  const byId = new Map(input.visits.map((visit) => [visit.id, visit]));
  const seen = new Set<string>();
  const assigned = new Map<string, Assignment>();
  const reservations = new Map<string, Interval>();
  const existing = new Set((input.context ?? []).map((item) => item.id));
  for (const item of input.context ?? []) {
    if (item.reservation) reservations.set(item.id, item.reservation);
  }
  const counts: Record<string, number> = {
    requested: input.visits.length,
    scheduled_checked: 0,
    scheduled_conditional: 0,
    retained_fixed: 0,
    unplaced: 0,
  };
  const issues: string[] = [];
  for (const row of actual.outcomes) {
    const id = row.activity_id ?? row.candidate_visit_id ?? '';
    const visit = byId.get(id);
    if (
      !visit ||
      seen.has(id) ||
      (row.activity_id !== undefined && row.candidate_visit_id !== undefined)
    ) {
      issues.push('identity:' + id);
      continue;
    }
    seen.add(id);
    if (row.activity_id) existing.add(id);
    const category = row.status.toLowerCase();
    if (!(category in counts) || category === 'requested') {
      issues.push('status:' + id);
      continue;
    }
    counts[category]++;
    if (row.status === 'UNPLACED') {
      if (!row.reason || row.timing || visit.fixed) issues.push('unplaced:' + id);
      if (visit.reservation) reservations.set(id, visit.reservation);
      continue;
    }
    const start = Date.parse(row.timing?.starts_at ?? '');
    const end = Date.parse(row.timing?.ends_at ?? '');
    if (
      ![start, end].every(Number.isSafeInteger) ||
      end <= start ||
      end - start !== visit.duration ||
      row.timing!.duration_minutes * 60000 !== visit.duration
    ) {
      issues.push('duration:' + id);
    }
    if (visit.fixed) {
      if (row.status !== 'RETAINED_FIXED' || start !== visit.fixed[0] || end !== visit.fixed[1]) {
        issues.push('fixed:' + id);
      }
    } else {
      if (row.status === 'RETAINED_FIXED') issues.push('fixed:' + id);
      if (start < input.window[0] || end > input.window[1]) issues.push('availability:' + id);
      if (!visit.windows.some(([lo, hi]) => start >= lo && end <= hi)) issues.push('hours:' + id);
      if (visit.lastAdmission !== undefined && start > visit.lastAdmission)
        issues.push('admission:' + id);
    }
    assigned.set(id, { id, start, end });
  }
  for (const id of byId.keys()) if (!seen.has(id)) issues.push('missing:' + id);
  for (const [key, value] of Object.entries(counts)) {
    if (actual.counts[key] !== value) issues.push('count:' + key);
  }
  const ordered = actual.ordered_occurrence_ids.filter((id) => assigned.has(id));
  const expectedOrder = new Set([...existing, ...assigned.keys()]);
  const actualOrder = new Set(actual.ordered_occurrence_ids);
  if (
    actualOrder.size !== actual.ordered_occurrence_ids.length ||
    actualOrder.size !== expectedOrder.size ||
    [...expectedOrder].some((id) => !actualOrder.has(id))
  )
    issues.push('order');
  for (const [id, timing] of assigned) {
    for (const [reservedId, interval] of reservations) {
      if (timing.start < interval[1] && interval[0] < timing.end)
        issues.push('reserved:' + id + '/' + reservedId);
    }
  }
  for (let i = 1; i < ordered.length; i++) {
    const from = byId.get(ordered[i - 1])!;
    const to = byId.get(ordered[i])!;
    const travel = input.routes[from.node][to.node];
    if (travel == null || assigned.get(from.id)!.end + travel > assigned.get(to.id)!.start) {
      issues.push('leg:' + from.id + '>' + to.id);
    }
  }
  return issues;
}

/** Exhaustive search on known fixtures only. At a fixed permutation the
 * earliest admissible placement dominates later ones (static travel time).
 */
export function enumerate(input: Case) {
  if (input.visits.length > 8) throw new RangeError('Reference fixture cap is eight visits');
  if (input.context?.length || input.visits.some((v) => v.reservation))
    throw new RangeError('Use verifyDay for a witness containing retained reservations');
  const index = new Map(input.visits.map((v, i) => [v.id, i]));
  let best: Assignment[] = [];
  let bestCost = [0, 0, 0];
  let bestKey = '';
  function extend(
    prefix: Assignment[],
    remaining: Visit[],
    previous: Visit | undefined,
    clock: number,
    travelMs: number,
    waitingMs: number,
    disruption: number,
  ) {
    if (!remaining.some((visit) => visit.fixed) && prefix.length >= best.length) {
      const cost = [travelMs, waitingMs, disruption];
      const differing = cost.findIndex((value, i) => value !== bestCost[i]);
      const key = prefix.map((a) => a.id).join('\u0000');
      if (
        prefix.length > best.length ||
        (differing === -1 ? key < bestKey : cost[differing] < bestCost[differing])
      ) {
        best = [...prefix];
        bestCost = cost;
        bestKey = key;
      }
    }
    for (const visit of remaining) {
      const travel = previous ? input.routes[previous.node][visit.node] : 0;
      if (travel == null) continue;
      const arrival = clock + travel;
      let start: number;
      if (visit.fixed) {
        if (visit.fixed[0] < arrival) continue;
        start = visit.fixed[0];
      } else {
        start = Infinity;
        for (const [lo, hi] of visit.windows) {
          const first = Math.max(arrival, lo, input.window[0]);
          if (
            first <= (visit.lastAdmission ?? Infinity) &&
            first + visit.duration <= Math.min(hi, input.window[1])
          )
            start = Math.min(start, first);
        }
        if (!Number.isFinite(start)) continue;
      }
      const end = start + visit.duration;
      extend(
        [...prefix, { id: visit.id, start, end }],
        remaining.filter((other) => other !== visit),
        visit,
        end,
        travelMs + travel,
        waitingMs + (prefix.length || !visit.fixed ? start - arrival : 0),
        disruption + (previous ? Math.max(0, index.get(previous.id)! - index.get(visit.id)!) : 0),
      );
    }
  }
  extend(
    [],
    input.visits,
    undefined,
    Math.min(input.window[0], ...input.visits.map((v) => v.fixed?.[0] ?? Infinity)),
    0,
    0,
    0,
  );
  return best;
}

export function overlapPairs(
  rows: readonly { id: string; startMs: number | null; endMs: number | null }[],
) {
  const pairs: string[] = [];
  for (let a = 0; a < rows.length; a++) {
    const first = rows[a];
    if (first.startMs === null || first.endMs === null) continue;
    for (const next of rows.slice(a + 1)) {
      if (
        next.startMs !== null &&
        next.endMs !== null &&
        first.startMs < next.endMs &&
        next.startMs < first.endMs
      ) {
        pairs.push([first.id, next.id].sort().join('/'));
      }
    }
  }
  return pairs.sort();
}
