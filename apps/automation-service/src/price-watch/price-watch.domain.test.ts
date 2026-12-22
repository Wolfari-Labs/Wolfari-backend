import { describe, expect, it } from 'vitest';
import { AutomationV1 } from '@wolfari/contracts/grpc';
import { PriceWatchError } from './price-watch.errors';
import {
  expectedVersion,
  mergeWatchPatch,
  normalizeWatch,
  pageLimit,
  transition,
} from './price-watch.domain';

const context = {
  tripId: '11111111-1111-4111-8111-111111111111',
  userId: '22222222-2222-4222-8222-222222222222',
  membershipId: '33333333-3333-4333-8333-333333333333',
};
const now = new Date('2026-10-22T00:00:00.000Z');
const input = (): AutomationV1.PriceWatchWrite => ({
  provider: 'mock_flight',
  origin: 'dad',
  destination: 'sgn',
  departure_date: '2026-11-01',
  return_date: '2026-11-03',
  journey_type: AutomationV1.JourneyType.JOURNEY_TYPE_ROUND_TRIP,
  passengers: { adults: 2, children: 1, infants: 1 },
  cabin_class: 'economy',
  currency: 'vnd',
  threshold_price: '2500000',
  departure_at: { seconds: String(Date.parse('2026-11-01T02:00:00Z') / 1000), nanos: 0 },
});

function code(work: () => unknown, expected: string) {
  expect(work).toThrowError(PriceWatchError);
  try {
    work();
  } catch (error) {
    expect((error as PriceWatchError).code).toBe(expected);
  }
}

describe('price watch domain', () => {
  it('limits cached fares to one adult, one way and economy with VND', () => {
    const single = {
      ...input(),
      provider: 'TRAVELPAYOUTS_CACHE',
      return_date: undefined,
      journey_type: AutomationV1.JourneyType.JOURNEY_TYPE_ONE_WAY,
      passengers: { adults: 1, children: 0, infants: 0 },
      cabin_class: 'ECONOMY',
    };
    expect(normalizeWatch(single, context, now).query.provider).toBe('TRAVELPAYOUTS_CACHE');
    for (const patch of [
      { passengers: { adults: 2, children: 0, infants: 0 } },
      { passengers: { adults: 1, children: 1, infants: 0 } },
      { passengers: { adults: 1, children: 0, infants: 1 } },
      { cabin_class: 'BUSINESS' },
      { currency: 'USD' },
      { journey_type: AutomationV1.JourneyType.JOURNEY_TYPE_ROUND_TRIP, return_date: '2026-11-03' },
    ])
      expect(() => normalizeWatch({ ...single, ...patch }, context, now)).toThrow();
  });
  it('normalizes every price-affecting field into a stable shared key', () => {
    const first = normalizeWatch(input(), context, now);
    const second = normalizeWatch({ ...input(), provider: ' MOCK_FLIGHT ' }, context, now);
    expect(first.query).toEqual({
      provider: 'MOCK_FLIGHT',
      transport_type: 'FLIGHT',
      origin: 'DAD',
      destination: 'SGN',
      departure_date: '2026-11-01',
      return_date: '2026-11-03',
      journey_type: 'ROUND_TRIP',
      adults: 2,
      children: 1,
      infants: 1,
      passenger_count: 4,
      cabin_class: 'ECONOMY',
      currency: 'VND',
      departure_at: '2026-11-01T02:00:00.000Z',
    });
    expect(first.canonical_key).toBe(second.canonical_key);
    expect(first.expires_at).toBe('2026-11-01T02:00:00.000Z');
  });

  it('keeps threshold outside the shared query key but inside request identity', () => {
    const first = normalizeWatch(input(), context, now);
    const second = normalizeWatch({ ...input(), threshold_price: '2400000' }, context, now);
    expect(second.canonical_key).toBe(first.canonical_key);
    expect(second.request_hash).not.toBe(first.request_hash);
  });

  it('separates the same route and passenger mix on different departure days', () => {
    const original = normalizeWatch(input(), context, now);
    const followingDay = normalizeWatch(
      {
        ...input(),
        departure_date: '2026-11-02',
        departure_at: { seconds: String(Date.parse('2026-11-02T02:00:00Z') / 1000), nanos: 0 },
      },
      context,
      now,
    );
    expect(followingDay.canonical_key).not.toBe(original.canonical_key);
  });

  it('rejects invalid routes, trip shapes, passengers, amounts and expired departures', () => {
    code(
      () => normalizeWatch({ ...input(), destination: 'dad' }, context, now),
      'VALIDATION_FAILED',
    );
    code(
      () => normalizeWatch({ ...input(), return_date: undefined }, context, now),
      'VALIDATION_FAILED',
    );
    code(
      () => normalizeWatch({ ...input(), passengers: { adults: 1, infants: 2 } }, context, now),
      'VALIDATION_FAILED',
    );
    code(
      () => normalizeWatch({ ...input(), threshold_price: '0' }, context, now),
      'VALIDATION_FAILED',
    );
    code(
      () => normalizeWatch({ ...input(), threshold_price: '9223372036854775808' }, context, now),
      'VALIDATION_FAILED',
    );
    code(
      () => normalizeWatch({ ...input(), departure_at: { seconds: '1', nanos: 0 } }, context, now),
      'VALIDATION_FAILED',
    );
    code(
      () => normalizeWatch({ ...input(), departure_date: '2026-11-02' }, context, now),
      'VALIDATION_FAILED',
    );
  });

  const instant = (value: string) => ({ seconds: String(Date.parse(value) / 1000), nanos: 0 });
  const stopAt = (value: string, patch: Partial<AutomationV1.PriceWatchWrite> = {}) => ({
    ...input(),
    departure_at: instant(value),
    ...patch,
  });
  const mismatch = (value: AutomationV1.PriceWatchWrite) => {
    try {
      normalizeWatch(value, context, now);
    } catch (error) {
      return (error as PriceWatchError).details?.reason;
    }
    return 'ACCEPTED';
  };

  it('stops at 05:00 Vietnam time for a 06:00 flight, which is 22:00 UTC the day before', () => {
    for (const timezone of [undefined, 'Asia/Ho_Chi_Minh']) {
      const value = normalizeWatch(
        stopAt('2026-11-01T05:00:00+07:00', { departure_timezone: timezone }),
        context,
        now,
      );
      expect(value.expires_at).toBe('2026-10-31T22:00:00.000Z');
      expect(value.query.departure_date).toBe('2026-11-01');
    }
  });

  it('compares the departure day where the flight leaves', () => {
    const local = { departure_timezone: 'Asia/Ho_Chi_Minh' };
    expect(mismatch(stopAt('2026-10-31T23:59:00+07:00', local))).toBe('DEPARTURE_DATE_MISMATCH');
    expect(mismatch(stopAt('2026-11-02T00:00:00+07:00', local))).toBe('DEPARTURE_DATE_MISMATCH');
    // The airport is in Vietnam whatever zone the device is in.
    expect(
      mismatch(stopAt('2026-11-01T05:00:00+07:00', { departure_timezone: 'America/New_York' })),
    ).toBe('ACCEPTED');
    expect(mismatch(stopAt('2026-11-01T05:00:00Z', { departure_timezone: 'Mars/Base' }))).toBe(
      'DEPARTURE_TIMEZONE_INVALID',
    );
    expect(mismatch(stopAt('2026-11-01T05:00:00Z', { departure_timezone: '+07:00' }))).toBe(
      'DEPARTURE_TIMEZONE_INVALID',
    );
  });

  it('keeps accepting the UTC day from clients that send no timezone', () => {
    // 20:00 UTC is already the next day in Vietnam; the current web form can send it.
    expect(mismatch(stopAt('2026-11-01T20:00:00Z'))).toBe('ACCEPTED');
    expect(mismatch(stopAt('2026-11-02T20:00:00Z'))).toBe('DEPARTURE_DATE_MISMATCH');
  });

  it('neither guesses nor wrongly rejects an airport it does not know', () => {
    const from = (value: string, patch = {}) => mismatch(stopAt(value, { origin: 'LAX', ...patch }));
    expect(from('2026-11-02T04:00:00Z')).toBe('ACCEPTED'); // 20:00 on 1 November in Los Angeles
    expect(from('2026-10-31T10:00:00Z')).toBe('ACCEPTED'); // midnight at UTC+14
    expect(from('2026-10-31T09:59:59Z')).toBe('DEPARTURE_DATE_MISMATCH');
    expect(from('2026-11-02T12:00:00Z')).toBe('DEPARTURE_DATE_MISMATCH');
    const zone = { departure_timezone: 'America/Los_Angeles' };
    expect(from('2026-11-02T04:00:00Z', zone)).toBe('ACCEPTED');
    expect(from('2026-11-02T09:00:00Z', zone)).toBe('DEPARTURE_DATE_MISMATCH');
  });

  it('keeps the shared key and request hash of watches stored before timezones', () => {
    for (const timezone of [undefined, 'Asia/Ho_Chi_Minh']) {
      const value = normalizeWatch({ ...input(), departure_timezone: timezone }, context, now);
      expect(value.canonical_key).toBe(
        '8c876fb7c92237b4417f508b73e67ef985938dcebb87830f24d88617f4bf1944',
      );
      expect(value.request_hash).toBe(
        '0957867a32cc53f8b58a41b29989efc5bcb73f2baf6c9e14a3297cc26dfa37d4',
      );
    }
  });

  it('edits the threshold of a watch stored under the UTC rule', () => {
    const stored = normalizeWatch(stopAt('2026-11-01T20:00:00Z'), context, now);
    const next = mergeWatchPatch(stored, { threshold_price: '2000000' }, context, now);
    expect(next.canonical_key).toBe(stored.canonical_key);
  });

  it('merges a patch without changing omitted values', () => {
    const current = normalizeWatch(input(), context, now);
    const next = mergeWatchPatch(current, { threshold_price: '2000000' }, context, now);
    expect(next.query).toEqual(current.query);
    expect(next.threshold_price).toBe('2000000');
  });

  it('supports explicit clearing and rejects an empty patch', () => {
    const current = normalizeWatch(input(), context, now);
    const next = mergeWatchPatch(
      current,
      {
        journey_type: AutomationV1.JourneyType.JOURNEY_TYPE_ONE_WAY,
        return_date: { clear: true },
      },
      context,
      now,
    );
    expect(next.query.return_date).toBeNull();
    code(() => mergeWatchPatch(current, {}, context, now), 'VALIDATION_FAILED');
  });

  it('allows only declared state transitions', () => {
    expect(transition('ACTIVE', 'PAUSE')).toBe('PAUSED');
    expect(transition('PAUSED', 'RESUME')).toBe('ACTIVE');
    expect(transition('ACTIVE', 'STOP')).toBe('STOPPED');
    code(() => transition('STOPPED', 'RESUME'), 'STATE_CONFLICT');
  });

  it('bounds page limits and versions', () => {
    expect(pageLimit(0)).toBe(20);
    expect(pageLimit(100)).toBe(100);
    expect(expectedVersion(1)).toBe(1);
    code(() => pageLimit(101), 'VALIDATION_FAILED');
    code(() => expectedVersion(0), 'VALIDATION_FAILED');
  });
});
