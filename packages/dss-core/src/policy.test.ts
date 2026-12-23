import { expect, it } from 'vitest';
import { DSS_SCOPE, duration } from './index';
it('preserves timed intervals before venue estimates', () => {
  const base = { taxonomy: 'museum', interval: { startMs: 30000, endMs: 120500, movable: false } };
  expect(duration({ ...base, overrideMinutes: 10 }).minutes).toBe(90500 / 60000);
  expect(duration({ ...base, interval: { ...base.interval, movable: true } }).minutes).toBe(
    90500 / 60000,
  );
});
it('uses only positive durations and the closed taxonomy table', () => {
  expect(DSS_SCOPE).toEqual(['01', '22', '31', '46', '48', '79']);
  expect(duration({ taxonomy: 'museum', savedMinutes: 0 })).toEqual({
    minutes: 90,
    origin: 'POLICY_ESTIMATE',
    policy: 'dss-duration-v2',
  });
  for (const taxonomy of ['accommodation', 'transport_hub', 'traveler_service', 'other', 'constructor'])
    expect(duration({ taxonomy }).minutes).toBeNull();
});
