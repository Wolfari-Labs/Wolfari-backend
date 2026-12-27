import { expect, it } from 'vitest';
import { parseAssignDaysRequest } from './assign-request';
import { parseDssInstant, parseRouteOrderRequest } from './request';
const id = '12345678-1234-4123-8123-123456789abc';
const day = {
  scheduled_date: '2026-12-07',
  available_windows: [
    {
      starts_at: '2026-12-07T07:30:00+07:00',
      ends_at: '2026-12-07T08:30:00+07:00',
    },
  ],
  requested: [{ activity_id: id }],
  movable_activity_ids: [],
};
const request = {
  expected_plan_version: 1,
  travel_mode: 'WALKING',
  apply_mode: 'ORDER_ONLY',
  days: [day],
};
it('normalizes explicit offsets and rejects invalid, naive, or impossible instants', () => {
  expect(parseRouteOrderRequest(request).days[0].available_windows[0].starts_at).toBe(
    '2026-12-07T00:30:00.000Z',
  );
  for (const t of [
    '2026-02-30T08:00:00Z',
    '2026-12-07T08:00:00',
    '2026-12-07T24:00:00Z',
    '2026-12-07T00:60:00Z',
  ])
    expect(() => parseDssInstant(t)).toThrow();
});
it('checks scope, original occurrence counts, duplicate references, override identity, and creation intent', () => {
  const parse = (patch: Record<string, unknown>) =>
    parseRouteOrderRequest({ ...request, days: [{ ...day, ...patch }] });
  expect(() => parse({ requested: Array(51).fill(null) })).toThrow('DSS_SCOPE_TOO_LARGE');
  expect(() => parseRouteOrderRequest({ ...request, region_codes: ['77'] })).toThrow(
    'UNSUPPORTED_DSS_SCOPE',
  );
  expect(() =>
    parse({ requested: [{ activity_id: id }, { activity_id: id.toUpperCase() }] }),
  ).toThrow('DUPLICATE_REFERENCE');
  expect(() => parse({ requested: [{ selected_location_id: id }] })).toThrow(
    'AMBIGUOUS_VISIT_REFERENCE',
  );
  const ref = { selected_location_id: id, occurrence_key: 'A', intent: 'CREATE_ACTIVITY' };
  expect(
    parse({ requested: [ref, { ...ref, occurrence_key: 'B' }] }).days[0].requested,
  ).toHaveLength(2);
  expect(() =>
    parse({
      requested: [ref],
      duration_overrides: [
        { occurrence: { ...ref, selected_location_id: id.replace('a', 'f') }, minutes: 3 },
      ],
    }),
  ).toThrow('INVALID_DURATION_OVERRIDE');
});
it('keeps the choice about meal breaks and refuses anything but a yes or no', () => {
  expect(parseRouteOrderRequest(request).meal_breaks).toBeUndefined();
  expect(parseRouteOrderRequest({ ...request, meal_breaks: false }).meal_breaks).toBe(false);
  expect(() => parseRouteOrderRequest({ ...request, meal_breaks: 'no' })).toThrow(
    'INVALID_MEAL_BREAKS',
  );
});
it('accepts a complete day assignment and refuses a malformed one', () => {
  const window = { starts_at: '2027-01-08T01:00:00Z', ends_at: '2027-01-08T15:00:00Z' };
  const assign = {
    kind: 'ASSIGN_DAYS',
    expected_plan_version: 1,
    travel_mode: 'DRIVING',
    pace: 'BALANCED',
    meal_breaks: true,
    base_location_id: null,
    baseline: { kind: 'SAVED_ORDER' },
    days: [{ date: '2027-01-08', window }],
    pool: [{ selected_location_id: id, occurrence_key: 'auto:1' }, { activity_id: id }],
    fixed_day: [{ activity_id: 'a', date: '2027-01-08', movable: true }],
  };
  expect(parseAssignDaysRequest(assign)).toEqual(assign);
  for (const wrong of [
    { pace: 'FAST' },
    { days: [] },
    { days: [assign.days[0], assign.days[0]] },
    { days: [{ date: '2027-01-08', window: { ...window, ends_at: window.starts_at } }] },
    { pool: [{ selected_location_id: id }] },
    { fixed_day: [{ activity_id: 'a', date: '2027-01-08' }] },
    { baseline: {} },
  ])
    expect(() => parseAssignDaysRequest({ ...assign, ...wrong })).toThrow();
});
