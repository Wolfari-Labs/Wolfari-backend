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
  lastAdmission?: number;
};
export type Case = {
  visits: Visit[];
  window: Interval;
  routes: (number | null)[][];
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
    if (!visit || seen.has(id)) {
      issues.push('identity:' + id);
      continue;
    }
    seen.add(id);
    const category = row.status.toLowerCase();
    if (!(category in counts) || category === 'requested') {
      issues.push('status:' + id);
      continue;
    }
    counts[category]++;
    if (row.status === 'UNPLACED') {
      if (!row.reason || row.timing || visit.fixed) issues.push('unplaced:' + id);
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
  if (new Set(ordered).size !== assigned.size || ordered.length !== assigned.size)
    issues.push('order');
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
  let best: Assignment[] = [];
  function extend(
    prefix: Assignment[],
    remaining: Visit[],
    previous: Visit | undefined,
    clock: number,
  ) {
    if (!remaining.some((visit) => visit.fixed) && prefix.length > best.length) best = [...prefix];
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
      );
    }
  }
  extend(
    [],
    input.visits,
    undefined,
    Math.min(input.window[0], ...input.visits.map((v) => v.fixed?.[0] ?? Infinity)),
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
