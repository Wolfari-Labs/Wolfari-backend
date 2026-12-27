import type {
  ApplyGroup,
  Assessment,
  DecisionEvidence,
  PreviewReceipt,
  RequestedCounts,
  RouteOrderRequest,
  VisitOutcome,
} from '@wolfari/dss-core';
import { DURATION_POLICY_VERSIONS, parseDssInstant } from '@wolfari/dss-core';
import { fail } from '../trip-common';
import { check, isList, nonempty } from './dss-check';
import { canonicalHash } from './dss-input';
import { checkQuality, plannerDay } from './dss-planner-fields';
import type { AutoSummary } from './dss-summary';
import {
  activityDay,
  localDay,
  replaceOrder,
  type DssActivity,
  type DssSnapshot,
} from './dss-snapshot';

export type Decision = Pick<
  PreviewReceipt,
  | 'versions'
  | 'counts'
  | 'day_results'
  | 'search_stop_reason'
  | 'quality'
  | 'provider_evidence'
  | 'apply_groups'
  | 'proposal_assessment'
  | 'resulting_plan_assessment'
> & {
  decision_evidence_hash?: string;
  /** Only for a plan built from an `auto` request; stored so that later reads say the same. */
  summary?: AutoSummary;
};
export interface StoredRoute {
  scope: RouteOrderRequest;
  snapshot: DssSnapshot;
  decision: Decision;
  integrity: string;
}
const eq = (a: unknown, b: unknown) => canonicalHash(a) === canonicalHash(b);
const sameSet = (a: readonly string[], b: readonly string[]) =>
  eq([...a].sort(), [...b].sort()) && new Set(a).size === a.length;
export function visitId(v: VisitOutcome) {
  return v.activity_id ?? v.candidate_visit_id!;
}
function checkCounts(value: RequestedCounts, expected: RequestedCounts) {
  check(
    value && Object.entries(expected).every(([k, n]) => value[k as keyof RequestedCounts] === n),
  );
}
const zero = (): RequestedCounts => ({
  requested: 0,
  scheduled_checked: 0,
  scheduled_conditional: 0,
  retained_fixed: 0,
  unplaced: 0,
});
function assessment(a: Assessment) {
  check(
    a &&
      ['COMPLETE', 'PARTIAL'].includes(a.completeness) &&
      ['FEASIBLE', 'INFEASIBLE', 'INDETERMINATE'].includes(a.feasibility),
  );
  check(
    [a.scheduled, a.retained_fixed, a.unplaced].every((n) => Number.isSafeInteger(n) && n >= 0),
  );
}
function checkSummary(a: Assessment, c: RequestedCounts) {
  assessment(a);
  check(a.completeness === (c.unplaced ? 'PARTIAL' : 'COMPLETE'));
  check(
    a.scheduled === c.scheduled_checked + c.scheduled_conditional &&
      a.retained_fixed === c.retained_fixed &&
      a.unplaced === c.unplaced,
  );
}
export function validateEvidence(evidence: readonly DecisionEvidence[]) {
  check(Array.isArray(evidence));
  const ids = new Set<string>();
  for (const e of evidence) {
    check(e && nonempty(e.id) && !ids.has(e.id) && nonempty(e.source) && nonempty(e.record_id));
    for (const k of ['revision', 'license', 'attribution', 'fetched_at'] as const)
      check(e[k] === null || typeof e[k] === 'string');
    check(e.fetched_at === null || Number.isFinite(Date.parse(e.fetched_at)));
    check((e.stale === null || typeof e.stale === 'boolean') && typeof e.is_mock === 'boolean');
    if (e.evidence_hash !== undefined)
      check(typeof e.evidence_hash === 'string' && /^[0-9a-f]{64}$/.test(e.evidence_hash));
    ids.add(e.id);
  }
  return ids;
}
export function validateDecision(
  raw: unknown,
  scope: RouteOrderRequest,
  base: DssSnapshot,
): Decision {
  try {
    const d = raw as Decision;
    check(d && nonempty(d.search_stop_reason) && d.versions);
    for (const k of ['algorithm', 'policy', 'config', 'catalog', 'enrichment'] as const)
      check(nonempty(d.versions[k]));
    for (const k of ['graph', 'profile'] as const)
      check(nonempty(d.versions[k]) || d.versions[k] === null);
    check(
      typeof d.decision_evidence_hash === 'string' &&
        /^[a-f0-9]{64}$/.test(d.decision_evidence_hash),
    );
    const evidence = validateEvidence(d.provider_evidence);
    assessment(d.proposal_assessment);
    assessment(d.resulting_plan_assessment);
    check(
      isList(d.day_results) &&
        sameSet(
          d.day_results.map((x) => x.scheduled_date),
          scope.days.map((x) => x.scheduled_date),
        ),
    );
    const sum = zero();
    const byId = new Map(base.activities.map((a) => [a.id, a]));
    const outcomes = new Map<string, VisitOutcome>();
    const dayOf = new Map<string, string>();
    for (const day of d.day_results) {
      const req = scope.days.find((x) => x.scheduled_date === day.scheduled_date)!;
      const wanted = req.requested.map((r) =>
        'activity_id' in r
          ? r.activity_id
          : base.candidates.find((c) => r.occurrence_key === c.occurrence_key)!.candidate_visit_id,
      );
      check(sameSet(wanted, day.scope_of_check.requested_ids));
      const inDay = base.activities.filter((a) => {
        if (wanted.includes(a.id)) return false;
        if ((a.effective_date ?? activityDay(a, base.timezone)) === day.scheduled_date) return true;
        return (
          a.starts_at &&
          a.ends_at &&
          localDay(a.starts_at, base.timezone) <= day.scheduled_date &&
          localDay(new Date(Date.parse(a.ends_at) - 1).toISOString(), base.timezone) >=
            day.scheduled_date
        );
      });
      check(
        sameSet(
          day.scope_of_check.context_ids,
          inDay.map((a) => a.id),
        ),
      );
      check(sameSet(wanted, day.outcomes.map(visitId)));
      const count = zero();
      count.requested = wanted.length;
      for (const o of day.outcomes) {
        const id = visitId(o);
        outcomes.set(id, o);
        dayOf.set(id, day.scheduled_date);
        if ('activity_id' in o)
          check(
            !('candidate_visit_id' in o) &&
              !('selected_location_id' in o) &&
              !('occurrence_key' in o) &&
              byId.has(id),
          );
        else
          check(
            base.candidates.some(
              (c) =>
                c.candidate_visit_id === id &&
                c.occurrence_key === o.occurrence_key &&
                c.selected_location_id === o.selected_location_id,
            ),
          );
        if (o.status === 'UNPLACED') {
          check(nonempty(o.reason) && !('timing' in o));
          count.unplaced++;
          continue;
        }
        check(['RETAINED_FIXED', 'SCHEDULED_CHECKED', 'SCHEDULED_CONDITIONAL'].includes(o.status));
        const saved = byId.get(id);
        if (saved?.starts_at && !req.movable_activity_ids.includes(id))
          check(o.status === 'RETAINED_FIXED');
        const t = o.timing,
          start = parseDssInstant(t.starts_at),
          end = parseDssInstant(t.ends_at);
        check(
          end > start &&
            typeof t.duration_minutes === 'number' &&
            Number.isFinite(t.duration_minutes) &&
            t.duration_minutes > 0 &&
            Math.abs(end - start - t.duration_minutes * 60000) < 1 &&
            ['INTERVAL', 'USER_OVERRIDE', 'SAVED', 'POI_ESTIMATE', 'POLICY_ESTIMATE'].includes(
              t.duration_origin,
            ) &&
            (t.duration_origin === 'POLICY_ESTIMATE'
              ? DURATION_POLICY_VERSIONS.includes(t.duration_policy_version ?? '')
              : t.duration_policy_version === null),
        );
        if (o.status === 'RETAINED_FIXED') {
          const a = byId.get(id);
          check(
            a?.starts_at &&
              a.ends_at &&
              Date.parse(a.starts_at) === start &&
              Date.parse(a.ends_at) === end,
          );
          count.retained_fixed++;
        } else {
          check(
            req.available_windows.some(
              (w) => parseDssInstant(w.starts_at) <= start && end <= parseDssInstant(w.ends_at),
            ),
          );
          if (o.status === 'SCHEDULED_CHECKED') count.scheduled_checked++;
          else count.scheduled_conditional++;
        }
      }
      checkCounts(day.counts, count);
      for (const k of Object.keys(sum) as (keyof RequestedCounts)[]) sum[k] += count[k];
      check(
        isList(day.ordered_occurrence_ids) &&
          new Set(day.ordered_occurrence_ids).size === day.ordered_occurrence_ids.length &&
          day.ordered_occurrence_ids.every(
            (id) => wanted.includes(id) || day.scope_of_check.context_ids.includes(id),
          ),
      );
      check(
        sameSet(day.ordered_occurrence_ids, [
          ...day.scope_of_check.context_ids,
          ...day.outcomes.filter((o) => !!o.activity_id || o.status !== 'UNPLACED').map(visitId),
        ]),
      );
      for (const notes of [day.assumptions, day.warnings, day.unchecked_constraints]) {
        check(isList(notes));
        for (const n of notes)
          check(
            nonempty(n.reason) &&
              isList(n.occurrence_ids) &&
              n.occurrence_ids.every(
                (id) => wanted.includes(id) || day.scope_of_check.context_ids.includes(id),
              ) &&
              isList(n.evidence_ids) &&
              n.evidence_ids.every((id) => evidence.has(id)),
          );
      }
      checkSummary(day.proposal_assessment, count);
      checkSummary(day.resulting_plan_assessment, count);
    }
    checkCounts(d.counts, sum);
    checkSummary(d.proposal_assessment, sum);
    checkSummary(d.resulting_plan_assessment, sum);
    check(
      isList(d.apply_groups) && (sum.unplaced !== sum.requested || d.apply_groups.length === 0),
    );
    const groups = new Set<string>(),
      groupedDays = new Set<string>();
    for (const g of d.apply_groups) {
      check(
        typeof g.item_id === 'string' && /^[0-9a-f]{24}$/.test(g.item_id) && !groups.has(g.item_id),
      );
      groups.add(g.item_id);
      check(
        isList(g.dates) &&
          isList(g.operations) &&
          isList(g.before_order) &&
          isList(g.resulting_order) &&
          g.dates.length > 0 &&
          g.operations.length > 0,
      );
      for (const date of g.dates) {
        const day = d.day_results.find((x) => x.scheduled_date === date);
        check(
          day && !groupedDays.has(date) && day.proposal_assessment.feasibility !== 'INFEASIBLE',
        );
        groupedDays.add(date);
      }
      const before = base.activities
        .filter((a) => g.dates.includes(activityDay(a, base.timezone) ?? dayOf.get(a.id) ?? ''))
        .map((a) => a.id);
      check(eq(g.before_order, before));
      const created: string[] = [],
        patched = new Set<string>();
      let reordered = false;
      for (const op of g.operations) {
        const allowedKeys =
          op.type === 'REORDER'
            ? ['type', 'activity_ids']
            : op.type === 'SET_TIME'
              ? ['type', 'activity_id', 'starts_at', 'ends_at']
              : [
                  'type',
                  'candidate_visit_id',
                  'selected_location_id',
                  'scheduled_date',
                  'duration_minutes',
                ];
        check(op && Object.keys(op).every((k) => allowedKeys.includes(k)));
        if (op.type === 'REORDER') {
          check(!reordered && eq(op.activity_ids, g.resulting_order));
          reordered = true;
          continue;
        }
        check(op.type === 'CREATE_ACTIVITY' || op.type === 'SET_TIME');
        const id = op.type === 'CREATE_ACTIVITY' ? op.candidate_visit_id : op.activity_id,
          o = outcomes.get(id);
        check(
          o &&
            (o.status === 'SCHEDULED_CHECKED' || o.status === 'SCHEDULED_CONDITIONAL') &&
            g.dates.includes(dayOf.get(id)!),
        );
        if (op.type === 'CREATE_ACTIVITY') {
          check(
            'selected_location_id' in o &&
              o.candidate_visit_id === id &&
              o.selected_location_id === op.selected_location_id &&
              op.duration_minutes === o.timing.duration_minutes &&
              dayOf.get(id) === op.scheduled_date,
          );
          created.push(id);
        } else {
          check(scope.apply_mode === 'ORDER_AND_TIME' && !patched.has(id));
          patched.add(id);
          const a = byId.get(id),
            permission = scope.days.find((day) => day.scheduled_date === dayOf.get(id))!;
          check(!a?.starts_at || permission.movable_activity_ids.includes(id));
          check(
            parseDssInstant(op.starts_at) === parseDssInstant(o.timing.starts_at) &&
              parseDssInstant(op.ends_at) === parseDssInstant(o.timing.ends_at),
          );
        }
      }
      check(sameSet(g.resulting_order, [...before, ...created]));
      if (g.dates.length === 1) {
        const day = d.day_results.find((v) => v.scheduled_date === g.dates[0])!;
        check(
          eq(
            day.ordered_occurrence_ids.filter((id) => g.resulting_order.includes(id)),
            g.resulting_order,
          ),
        );
        check(
          day.outcomes.every(
            (o) =>
              !o.candidate_visit_id ||
              o.status === 'UNPLACED' ||
              created.includes(o.candidate_visit_id),
          ),
        );
        for (const outcome of day.outcomes)
          if (
            scope.apply_mode === 'ORDER_AND_TIME' &&
            (outcome.status === 'SCHEDULED_CHECKED' || outcome.status === 'SCHEDULED_CONDITIONAL')
          ) {
            const a = byId.get(visitId(outcome));
            check(
              patched.has(visitId(outcome)) ||
                (!!a?.starts_at &&
                  !!a.ends_at &&
                  Date.parse(a.starts_at) === Date.parse(outcome.timing.starts_at) &&
                  Date.parse(a.ends_at) === Date.parse(outcome.timing.ends_at)),
            );
          }
      }
      check(
        reordered ||
          eq(
            g.resulting_order.filter((id) => byId.has(id)),
            before,
          ),
      );
      for (const id of patched) check(byId.has(id) || created.includes(id));
      // Untouched context and unplaced existing activities keep their own relative order.
      const protectedId = (id: string) =>
        !outcomes.has(id) || ['UNPLACED', 'RETAINED_FIXED'].includes(outcomes.get(id)!.status);
      check(eq(g.before_order.filter(protectedId), g.resulting_order.filter(protectedId)));
    }
    return {
      day_results: d.day_results.map((day) => plannerDay(day, base.timezone)),
      ...(d.quality === undefined ? {} : { quality: checkQuality(d.quality) }),
      counts: d.counts,
      apply_groups: d.apply_groups,
      versions: d.versions,
      provider_evidence: d.provider_evidence,
      decision_evidence_hash: d.decision_evidence_hash,
      search_stop_reason: d.search_stop_reason,
      proposal_assessment: d.proposal_assessment,
      resulting_plan_assessment: d.resulting_plan_assessment,
    };
  } catch {
    return fail('SERVICE_UNAVAILABLE', 503, { reason: 'INVALID_DSS_PROPOSAL' });
  }
}

export interface ProjectedRoute {
  order: string[];
  activities: Map<string, DssActivity>;
  created: Set<string>;
  timed: Set<string>;
}
export function projectGroups(base: DssSnapshot, groups: readonly ApplyGroup[]): ProjectedRoute {
  const activities = new Map(base.activities.map((a) => [a.id, { ...a }]));
  let order = base.activities.map((a) => a.id);
  const created = new Set<string>(),
    timed = new Set<string>();
  for (const g of groups) {
    order = replaceOrder(order, g.before_order, g.resulting_order);
    for (const op of g.operations)
      if (op.type === 'CREATE_ACTIVITY') {
        created.add(op.candidate_visit_id);
        activities.set(op.candidate_visit_id, {
          id: op.candidate_visit_id,
          scheduled_date: op.scheduled_date,
          selected_location_id: op.selected_location_id,
          activity_type: 'OTHER',
          starts_at: null,
          ends_at: null,
          duration_minutes: op.duration_minutes,
          position: 0,
        });
      }
    for (const op of g.operations)
      if (op.type === 'SET_TIME') {
        const a = activities.get(op.activity_id)!;
        if (
          Date.parse(a.starts_at ?? '') !== Date.parse(op.starts_at) ||
          Date.parse(a.ends_at ?? '') !== Date.parse(op.ends_at)
        )
          timed.add(a.id);
        a.starts_at = op.starts_at;
        a.ends_at = op.ends_at;
        a.scheduled_date = null;
      }
  }
  return { activities, order, created, timed };
}
/** Merging uses shared scope/reservations before selection; the saved logical order uses the original global slots. */
export function mergeDependencies(base: DssSnapshot, decision: Decision) {
  const groups = decision.apply_groups;
  const components = groups.map((g) => new Set(g.dates));
  const boundaries = groups.map((g) => {
    const touched = new Set(g.dates);
    for (const id of [...g.before_order, ...g.resulting_order]) {
      const a = base.activities.find((x) => x.id === id);
      if (a?.starts_at && a.ends_at)
        for (const day of decision.day_results) {
          const start = localDay(a.starts_at, base.timezone),
            end = localDay(new Date(Date.parse(a.ends_at) - 1).toISOString(), base.timezone);
          if (start <= day.scheduled_date && end >= day.scheduled_date)
            touched.add(day.scheduled_date);
        }
    }
    for (const op of g.operations)
      if (op.type === 'SET_TIME') {
        const start = localDay(op.starts_at, base.timezone),
          end = localDay(new Date(Date.parse(op.ends_at) - 1).toISOString(), base.timezone);
        for (const day of decision.day_results)
          if (start <= day.scheduled_date && day.scheduled_date <= end)
            touched.add(day.scheduled_date);
      }
    return touched;
  });
  const reservations = groups.map(
    (group) =>
      new Set([
        ...group.before_order,
        ...decision.day_results
          .filter((day) => group.dates.includes(day.scheduled_date))
          .flatMap((day) => [...day.scope_of_check.context_ids]),
      ]),
  );
  for (let i = 0; i < groups.length; i++)
    for (let j = i + 1; j < groups.length; j++)
      if (
        [...boundaries[i]!].some((d) => boundaries[j]!.has(d)) ||
        [...reservations[i]!].some((id) => reservations[j]!.has(id))
      ) {
        const a = components[i]!,
          b = components[j]!;
        if (a !== b) {
          for (const day of b) a.add(day);
          for (let k = 0; k < components.length; k++) if (components[k] === b) components[k] = a;
        }
      }
  return [...new Set(components)].map((dates) => {
    const members = groups.filter((g) => g.dates.some((d) => dates.has(d)));
    if (members.length === 1) return members[0]!;
    const p = projectGroups(base, members),
      ids = new Set(members.flatMap((g) => [...g.resulting_order]));
    const before_order = base.activities.map((a) => a.id).filter((id) => ids.has(id)),
      resulting_order = p.order.filter((id) => ids.has(id));
    return {
      dates: [...dates].sort(),
      item_id: canonicalHash(members.map((g) => g.item_id)).slice(0, 24),
      before_order,
      resulting_order,
      operations: [
        ...members.flatMap((g) => g.operations.filter((o) => o.type !== 'REORDER')),
        { type: 'REORDER' as const, activity_ids: resulting_order },
      ],
    };
  });
}
function overlapMs(a: DssActivity | undefined, b: DssActivity | undefined): number {
  if (!a?.starts_at || !a.ends_at || !b?.starts_at || !b.ends_at) return 0;
  return Math.max(
    0,
    Math.min(Date.parse(a.ends_at), Date.parse(b.ends_at)) -
      Math.max(Date.parse(a.starts_at), Date.parse(b.starts_at)),
  );
}
export function hasNewConflict(base: DssSnapshot, projected: ProjectedRoute) {
  const before = new Map(base.activities.map((a) => [a.id, a]));
  for (const id of projected.timed) {
    const changed = projected.activities.get(id);
    for (const other of projected.activities.values()) {
      if (
        other.id !== id &&
        overlapMs(changed, other) > overlapMs(before.get(id), before.get(other.id))
      )
        return true;
    }
  }
  return false;
}
