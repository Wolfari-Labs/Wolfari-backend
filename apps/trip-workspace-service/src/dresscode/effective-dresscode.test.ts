import { describe, expect, it } from 'vitest';
import {
  coversActivity,
  effectiveSession,
  resolveEffectiveDresscode,
  type ConfirmedScope,
  type EffectiveActivity,
} from './effective-dresscode';
import { normalizeSelection, type ColorRule, type GarmentRule } from './v11-domain';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const activity: EffectiveActivity = {
  id: id(1),
  plan_date: '2026-12-12',
  local_hour: 9,
};
const fixed = (hex: string): ColorRule => ({
  mode: 'FIXED',
  primary_color: { name_vi: hex, hex },
});
const aoDai: GarmentRule = {
  mode: 'REQUIRED',
  name: 'Áo dài',
  accepted_variants: ['Truyền thống', 'Cách tân'],
};
function confirmed(
  selection: Record<string, unknown>,
  attributes: ConfirmedScope['attributes'],
  decisionId = 'decision',
  extra: Partial<Pick<ConfirmedScope, 'status' | 'active'>> = {},
): ConfirmedScope {
  return {
    ...normalizeSelection(selection),
    decision_id: decisionId,
    attributes,
    status: 'CONFIRMED',
    active: true,
    ...extra,
  };
}
const direct = { origin: 'DIRECT' } as const;
const voted = { origin: 'POLL', poll_id: 'poll', option_id: 'option' } as const;

describe('canonical effective Dresscode resolves attributes independently', () => {
  it('keeps the trip color while replacing only the activity garment', () => {
    const trip = confirmed(
      { scope_type: 'TRIP' },
      { COLOR: { rule: fixed('#800080'), provenance: voted } },
      'trip',
    );
    const own = confirmed(
      { scope_type: 'ACTIVITY', target_id: activity.id },
      { GARMENT: { rule: aoDai, provenance: direct } },
      'own',
    );
    const result = resolveEffectiveDresscode(activity, [own, trip]);
    expect(result.color).toMatchObject({
      mode: 'FIXED',
      rule: fixed('#800080'),
      source: { decision_id: 'trip', provenance: { origin: 'POLL' } },
    });
    expect(result.garment).toMatchObject({
      mode: 'REQUIRED',
      rule: aoDai,
      source: { decision_id: 'own', provenance: { origin: 'DIRECT' } },
    });
    expect(resolveEffectiveDresscode(activity, [trip, own])).toEqual(result);
  });

  it('stops inherited color and garment requirements independently at explicit FREE', () => {
    const trip = confirmed(
      { scope_type: 'TRIP' },
      {
        COLOR: { rule: fixed('#800080'), provenance: direct },
        GARMENT: { rule: aoDai, provenance: voted },
      },
      'trip',
    );
    const own = confirmed(
      { scope_type: 'ACTIVITY', target_id: activity.id },
      {
        COLOR: { rule: { mode: 'FREE' }, provenance: voted },
        GARMENT: { rule: { mode: 'FREE' }, provenance: voted },
      },
      'own',
    );
    const result = resolveEffectiveDresscode(activity, [trip, own]);
    expect(result.color.mode).toBe('FREE');
    expect(result.garment.mode).toBe('FREE');
    expect(result.color.source?.decision_id).toBe('own');
    expect(result.garment.source?.decision_id).toBe('own');
  });

  it('tracks a confirmed dynamic INHERIT choice separately from its current value source', () => {
    const own = confirmed(
      { scope_type: 'ACTIVITY', target_id: activity.id },
      { COLOR: { rule: { mode: 'INHERIT' }, provenance: voted } },
      'own-inherit',
    );
    const day = confirmed(
      { scope_type: 'DAY', plan_date: activity.plan_date },
      { COLOR: { rule: { mode: 'INHERIT' }, provenance: direct } },
      'day-inherit',
    );
    const trip = confirmed(
      { scope_type: 'TRIP' },
      { COLOR: { rule: fixed('#800080'), provenance: direct } },
      'trip',
    );
    const first = resolveEffectiveDresscode(activity, [trip, own, day]);
    expect(first.color.inheritance_path.map((source) => source.decision_id)).toEqual([
      'own-inherit',
      'day-inherit',
    ]);
    expect(first.color.inheritance_path[0]?.provenance.origin).toBe('POLL');
    const changedTrip = confirmed(
      { scope_type: 'TRIP' },
      { COLOR: { rule: fixed('#0000FF'), provenance: voted } },
      'new-trip',
    );
    const next = resolveEffectiveDresscode(activity, [own, changedTrip, day]);
    expect(next.color.rule).toEqual(fixed('#0000FF'));
    expect(next.color.source?.decision_id).toBe('new-trip');
    expect(next.color.inheritance_path).toEqual(first.color.inheritance_path);
  });

  it('returns UNSET when no confirmed parent exists without claiming the group chose FREE', () => {
    const own = confirmed(
      { scope_type: 'ACTIVITY', target_id: activity.id },
      { COLOR: { rule: { mode: 'INHERIT' }, provenance: voted } },
      'inherit-only',
    );
    const result = resolveEffectiveDresscode(activity, [own]);
    expect(result.color).toMatchObject({ mode: 'UNSET', rule: null, source: null });
    expect(result.color.inheritance_path[0]?.decision_id).toBe('inherit-only');
    expect(result.garment).toEqual({
      mode: 'UNSET',
      rule: null,
      source: null,
      inheritance_path: [],
    });
  });

  it('ignores pending, ready-only, cancelled and ended records', () => {
    const trip = confirmed(
      { scope_type: 'TRIP' },
      { COLOR: { rule: fixed('#FFFFFF'), provenance: direct } },
      'official',
    );
    for (const status of ['DRAFT', 'VOTING', 'CLOSED', 'READY', 'CANCELLED']) {
      const pending = confirmed(
        { scope_type: 'ACTIVITY', target_id: activity.id },
        { COLOR: { rule: fixed('#000000'), provenance: voted } },
        'pending',
        { status },
      );
      expect(resolveEffectiveDresscode(activity, [pending, trip]).color.source?.decision_id).toBe(
        'official',
      );
    }
    expect(resolveEffectiveDresscode(activity, [{ ...trip, active: false }]).color.mode).toBe(
      'UNSET',
    );
  });

  it('uses ACTIVITY then SESSION then DAY then TRIP regardless of input order', () => {
    const scopes = [
      confirmed(
        { scope_type: 'ACTIVITY', target_id: activity.id },
        { COLOR: { rule: fixed('#111111'), provenance: direct } },
        'activity',
      ),
      confirmed(
        { scope_type: 'SESSION', plan_date: activity.plan_date, session: 'MORNING' },
        { COLOR: { rule: fixed('#222222'), provenance: direct } },
        'session',
      ),
      confirmed(
        { scope_type: 'DAY', plan_date: activity.plan_date },
        { COLOR: { rule: fixed('#333333'), provenance: direct } },
        'day',
      ),
      confirmed(
        { scope_type: 'TRIP' },
        { COLOR: { rule: fixed('#444444'), provenance: direct } },
        'trip',
      ),
    ];
    for (let offset = 0; offset < scopes.length; offset++) {
      const candidates = scopes.slice(offset).reverse();
      expect(resolveEffectiveDresscode(activity, candidates).color.source?.decision_id).toBe(
        scopes[offset]!.decision_id,
      );
    }
  });
});

describe('scope coverage follows current occurrence/day/session', () => {
  it('intersects selected activities with their current day and session', () => {
    const selectedDay = normalizeSelection({
      scope_type: 'DAY',
      plan_date: activity.plan_date,
      selection_mode: 'SELECTED',
      activity_ids: [activity.id],
    });
    const selectedMorning = normalizeSelection({
      scope_type: 'SESSION',
      plan_date: activity.plan_date,
      session: 'MORNING',
      selection_mode: 'SELECTED',
      activity_ids: [activity.id],
    });
    expect(coversActivity(activity, selectedDay)).toBe(true);
    expect(coversActivity({ ...activity, plan_date: '2026-12-13' }, selectedDay)).toBe(false);
    expect(coversActivity({ ...activity, local_hour: 15 }, selectedMorning)).toBe(false);
    expect(coversActivity({ ...activity, id: id(2) }, selectedDay)).toBe(false);
    const selectedTrip = normalizeSelection({
      scope_type: 'TRIP',
      selection_mode: 'SELECTED',
      activity_ids: [activity.id],
    });
    expect(coversActivity({ ...activity, plan_date: null, local_hour: null }, selectedTrip)).toBe(
      true,
    );
  });

  it('follows an ACTIVITY occurrence across days without applying to another visit to the same place', () => {
    const own = normalizeSelection({ scope_type: 'ACTIVITY', target_id: activity.id });
    expect(coversActivity({ ...activity, plan_date: '2026-12-15', local_hour: 20 }, own)).toBe(
      true,
    );
    expect(coversActivity({ ...activity, id: id(2) }, own)).toBe(false);
  });

  it('resolves a moved selected activity against the destination day', () => {
    const old = confirmed(
      {
        scope_type: 'DAY',
        plan_date: '2026-12-12',
        selection_mode: 'SELECTED',
        activity_ids: [activity.id],
      },
      { COLOR: { rule: fixed('#111111'), provenance: voted } },
      'old-day',
    );
    const destination = confirmed(
      { scope_type: 'DAY', plan_date: '2026-12-13' },
      { COLOR: { rule: fixed('#222222'), provenance: direct } },
      'new-day',
    );
    expect(
      resolveEffectiveDresscode({ ...activity, plan_date: '2026-12-13' }, [old, destination]).color
        .source?.decision_id,
    ).toBe('new-day');
  });

  it('uses one manual session before the start-hour suggestion and leaves untimed unassigned', () => {
    expect(effectiveSession(activity)).toBe('MORNING');
    expect(effectiveSession({ ...activity, session: 'EVENING' })).toBe('EVENING');
    expect(effectiveSession({ ...activity, local_hour: null })).toBeNull();
    expect(effectiveSession({ ...activity, local_hour: null, session: 'AFTERNOON' })).toBe(
      'AFTERNOON',
    );
    const evening = normalizeSelection({
      scope_type: 'SESSION',
      plan_date: activity.plan_date,
      session: 'EVENING',
    });
    expect(coversActivity({ ...activity, session: 'EVENING' }, evening)).toBe(true);
    expect(coversActivity({ ...activity, local_hour: null }, evening)).toBe(false);
    expect(coversActivity({ ...activity, plan_date: null, session: 'EVENING' }, evening)).toBe(
      false,
    );
    for (const hour of [-1, 24, 2.5])
      expect(() => effectiveSession({ ...activity, local_hour: hour })).toThrow(
        'VALIDATION_FAILED',
      );
  });
});

describe('resolver consistency and immutable projections', () => {
  it('fails on two same-priority official values instead of choosing by iteration order', () => {
    const first = confirmed(
      { scope_type: 'DAY', plan_date: activity.plan_date },
      { COLOR: { rule: fixed('#111111'), provenance: direct } },
      'first',
    );
    const second = confirmed(
      { scope_type: 'DAY', plan_date: activity.plan_date },
      { COLOR: { rule: fixed('#222222'), provenance: voted } },
      'second',
    );
    for (const candidates of [
      [first, second],
      [second, first],
    ])
      expect(() => resolveEffectiveDresscode(activity, candidates)).toThrow('STATE_CONFLICT');
  });

  it('does not invent a conflict between independent attributes at the same priority', () => {
    const color = confirmed(
      { scope_type: 'DAY', plan_date: activity.plan_date },
      { COLOR: { rule: fixed('#FFFFFF'), provenance: direct } },
      'color',
    );
    const garment = confirmed(
      { scope_type: 'DAY', plan_date: activity.plan_date },
      { GARMENT: { rule: aoDai, provenance: voted } },
      'garment',
    );
    const result = resolveEffectiveDresscode(activity, [color, garment]);
    expect(result.color.source?.decision_id).toBe('color');
    expect(result.garment.source?.decision_id).toBe('garment');
  });

  it('does not mutate input rules or provenance when a caller modifies the projection', () => {
    const trip = confirmed(
      { scope_type: 'TRIP' },
      { GARMENT: { rule: structuredClone(aoDai), provenance: { ...voted } } },
      'trip',
    );
    const before = structuredClone(trip);
    const result = resolveEffectiveDresscode(activity, [trip]);
    if (result.garment.rule?.mode === 'REQUIRED') {
      result.garment.rule.accepted_variants.push('Changed by consumer');
    }
    if (result.garment.source) result.garment.source.provenance.origin = 'DIRECT';
    expect(trip).toEqual(before);
  });
});
