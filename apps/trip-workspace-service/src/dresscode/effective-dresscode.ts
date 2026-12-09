import { fail } from '../trip-common';
import { sessionForHour, type Scope, type Session } from './domain';
import type { Attribute, ConfirmationOrigin, RuleByAttribute, ScopeSelection } from './v11-domain';

export type EffectiveActivity = {
  id: string;
  plan_date: string | null;
  local_hour: number | null;
  /** A non-null manual assignment takes precedence over the start-hour suggestion. */
  session?: Session | null;
};
export type AttributeProvenance = {
  origin: ConfirmationOrigin;
  confirmed_by?: string;
  confirmed_at?: string;
  poll_id?: string | null;
  option_id?: string | null;
  source_decision_id?: string;
};
export type ConfirmedAttribute<A extends Attribute = Attribute> = {
  rule: RuleByAttribute[A];
  provenance: AttributeProvenance;
};
export type ConfirmedScope = ScopeSelection & {
  decision_id: string;
  attributes: {
    COLOR?: ConfirmedAttribute<'COLOR'>;
    GARMENT?: ConfirmedAttribute<'GARMENT'>;
  };
  active?: boolean;
  /** Supplied non-confirmed states are ignored, even if a caller passed a pending proposal. */
  status?: string;
};
export type AttributeSource = {
  scope_type: Scope['scope_type'];
  scope_key: string;
  decision_id: string;
  provenance: AttributeProvenance;
};
export type ResolvedRule<A extends Attribute> = Exclude<RuleByAttribute[A], { mode: 'INHERIT' }>;
export type EffectiveAttribute<A extends Attribute = Attribute> =
  | {
      mode: 'UNSET';
      rule: null;
      source: null;
      inheritance_path: AttributeSource[];
    }
  | {
      mode: ResolvedRule<A>['mode'];
      rule: ResolvedRule<A>;
      source: AttributeSource;
      inheritance_path: AttributeSource[];
    };
export type EffectiveDresscode = {
  activity_id: string;
  plan_date: string | null;
  color: EffectiveAttribute<'COLOR'>;
  garment: EffectiveAttribute<'GARMENT'>;
};

const PRIORITY: Record<Scope['scope_type'], number> = {
  ACTIVITY: 4,
  SESSION: 3,
  DAY: 2,
  TRIP: 1,
};

export function effectiveSession(activity: EffectiveActivity): Session | null {
  if (activity.session != null) {
    if (!['MORNING', 'AFTERNOON', 'EVENING'].includes(activity.session))
      return fail('VALIDATION_FAILED', 400, { reason: 'INVALID_ACTIVITY_SESSION' });
    return activity.session;
  }
  if (activity.local_hour === null) return null;
  if (!Number.isInteger(activity.local_hour) || activity.local_hour < 0 || activity.local_hour > 23)
    return fail('VALIDATION_FAILED', 400, { reason: 'INVALID_ACTIVITY_HOUR' });
  return sessionForHour(activity.local_hour);
}

export function coversActivity(activity: EffectiveActivity, selected: ScopeSelection): boolean {
  if (selected.selection_mode === 'SELECTED' && !selected.activity_ids.includes(activity.id))
    return false;
  if (selected.scope_type === 'TRIP') return true;
  if (selected.scope_type === 'ACTIVITY') return selected.target_id === activity.id;
  if (activity.plan_date === null || activity.plan_date !== selected.plan_date) return false;
  return (
    selected.scope_type === 'DAY' ||
    (selected.session !== null && effectiveSession(activity) === selected.session)
  );
}

function sourceOf(scope: ConfirmedScope, attribute: Attribute): AttributeSource {
  return {
    scope_type: scope.scope_type,
    scope_key: scope.scope_key,
    decision_id: scope.decision_id,
    provenance: { ...scope.attributes[attribute]!.provenance },
  };
}

function resolveAttribute<A extends Attribute>(
  attribute: A,
  candidates: readonly ConfirmedScope[],
): EffectiveAttribute<A> {
  const inheritancePath: AttributeSource[] = [];
  for (const priority of [4, 3, 2, 1]) {
    const matching = candidates.filter(
      (candidate) => PRIORITY[candidate.scope_type] === priority && candidate.attributes[attribute],
    );
    if (matching.length > 1)
      return fail('STATE_CONFLICT', 409, {
        reason: 'SCOPE_CONFLICT',
        scope_key: matching[0]!.scope_key,
      });
    const selected = matching[0];
    if (!selected) continue;
    const confirmed = selected.attributes[attribute]!;
    const source = sourceOf(selected, attribute);
    if (confirmed.rule.mode === 'INHERIT') {
      inheritancePath.push(source);
      continue;
    }
    const rule = structuredClone(confirmed.rule) as ResolvedRule<A>;
    return {
      mode: rule.mode,
      rule,
      source,
      inheritance_path: inheritancePath,
    };
  }
  return { mode: 'UNSET', rule: null, source: null, inheritance_path: inheritancePath };
}

/** Pure projection: never applies drafts, polls, or ready-but-unconfirmed results. */
export function resolveEffectiveDresscode(
  activity: EffectiveActivity,
  confirmedScopes: readonly ConfirmedScope[],
): EffectiveDresscode {
  const candidates = confirmedScopes.filter(
    (candidate) =>
      candidate.active !== false &&
      (candidate.status === undefined || candidate.status === 'CONFIRMED') &&
      coversActivity(activity, candidate),
  );
  return {
    activity_id: activity.id,
    plan_date: activity.plan_date,
    color: resolveAttribute('COLOR', candidates),
    garment: resolveAttribute('GARMENT', candidates),
  };
}
