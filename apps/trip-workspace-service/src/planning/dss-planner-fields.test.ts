import type { DayResult } from '@wolfari/dss-core';
import { describe, expect, it } from 'vitest';
import { checkQuality, plannerDay } from './dss-planner-fields';

const date = '2032-01-16';
const zone = 'Asia/Ho_Chi_Minh';
const explanation = {
  reasons: ['BEST_TIME', 'SAME_AREA'],
  travel_from_previous: { minutes: 12, km: 4.5 },
  open: { start: '07:30', end: '24:00' },
};
const lunch = {
  kind: 'LUNCH',
  starts_at: date + 'T12:00:00+07:00',
  ends_at: date + 'T13:00:00+07:00',
};
const day = (over: Record<string, unknown> = {}, outcome: Record<string, unknown> = {}) =>
  ({
    scheduled_date: date,
    outcomes: [{ activity_id: 'a', status: 'SCHEDULED_CONDITIONAL', timing: {}, ...outcome }],
    ...over,
  }) as unknown as DayResult;

describe('Planner fields of a Travel answer', () => {
  it('leaves the answer of an older Travel release as it is', () => {
    expect(plannerDay(day(), zone)).toEqual(day());
  });
  it('keeps the agreed fields and drops anything added to them', () => {
    const checked = plannerDay(
      day(
        { breaks: [{ ...lunch, note: 'x' }], travel: { minutes: 30, km: 12.5, note: 'x' } },
        { explanation: { ...explanation, score: 9 } },
      ),
      zone,
    );
    expect(checked.breaks).toEqual([
      {
        kind: 'LUNCH',
        starts_at: date + 'T05:00:00.000Z',
        ends_at: date + 'T06:00:00.000Z',
      },
    ]);
    expect(checked.travel).toEqual({ minutes: 30, km: 12.5 });
    expect(checked.outcomes[0]).toHaveProperty('explanation', explanation);
  });
  it.each([
    [{ breaks: {} }],
    [{ breaks: [{ ...lunch, kind: 'TEA' }] }],
    [{ breaks: [{ ...lunch, ends_at: lunch.starts_at }] }],
    // Local midnight has passed, so this break belongs to another day.
    [{ breaks: [{ ...lunch, starts_at: date + 'T18:00:00Z', ends_at: date + 'T19:00:00Z' }] }],
    [{ travel: { minutes: -1, km: 2 } }],
    [{ travel: { minutes: 10 } }],
    [{}, { explanation: null }],
    [{}, { explanation, status: 'UNPLACED' }],
    [{}, { explanation: { ...explanation, reasons: ['CHEAP'] } }],
    [{}, { explanation: { ...explanation, reasons: ['BEST_TIME', 'BEST_TIME'] } }],
    [{}, { explanation: { ...explanation, travel_from_previous: { minutes: 'x', km: 1 } } }],
    [{}, { explanation: { ...explanation, open: { start: '24:00', end: '24:00' } } }],
  ])('refuses %j %j', (over: Record<string, unknown>, outcome?: Record<string, unknown>) => {
    expect(() => plannerDay(day(over, outcome), zone)).toThrow('Invalid Travel');
  });
  it('accepts only complete, counted quality numbers', () => {
    const quality = {
      travel_minutes: 40,
      travel_km: 18.5,
      closed_visits: 0,
      tight_transfers: 1,
      overlaps: 0,
    };
    expect(checkQuality({ ...quality, score: 3 })).toEqual(quality);
    for (const change of [{ overlaps: 0.5 }, { travel_km: null }, { closed_visits: -1 }])
      expect(() => checkQuality({ ...quality, ...change })).toThrow('Invalid Travel');
  });
});
