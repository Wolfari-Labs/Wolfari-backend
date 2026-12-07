import { describe, expect, it } from 'vitest';
import {
  colors,
  constraints,
  effectiveScopeKeys,
  futureDeadline,
  scope,
  sessionForHour,
  tallyVotes,
} from './domain';
import {
  activityInsideScope,
  assertOptionConstraints,
  categoryForActivity,
  researchSnapshot,
} from './dresscode.service';

const activityId = '11111111-1111-4111-8111-111111111111';

describe('dresscode scopes and canonical colors', () => {
  it('builds unambiguous scope keys and rejects mixed scope references', () => {
    expect(scope({ scope_type: 'TRIP' }).scope_key).toBe('TRIP');
    expect(scope({ scope_type: 'DAY', target_id: '2026-12-07' }).scope_key).toBe('DAY:2026-12-07');
    expect(
      scope({ scope_type: 'SESSION', plan_date: '2026-12-07', session: 'MORNING' }).scope_key,
    ).toBe('SESSION:2026-12-07:MORNING');
    expect(scope({ scope_type: 'ACTIVITY', target_id: activityId }).scope_key).toBe(
      `ACTIVITY:${activityId}`,
    );
    expect(() => scope({ scope_type: 'DAY', plan_date: '2026-02-30' })).toThrow(
      'VALIDATION_FAILED',
    );
    expect(() =>
      scope({ scope_type: 'ACTIVITY', target_id: activityId, plan_date: '2026-12-07' }),
    ).toThrow('VALIDATION_FAILED');
    expect(() => scope({ scope_type: 'TRIP', target_id: activityId })).toThrow('VALIDATION_FAILED');
  });
  it('follows an activity across days while day and session membership re-evaluate', () => {
    const activityScope = scope({ scope_type: 'ACTIVITY', target_id: activityId });
    const dayScope = scope({ scope_type: 'DAY', plan_date: '2026-12-07' });
    const morning = scope({ scope_type: 'SESSION', plan_date: '2026-12-07', session: 'MORNING' });
    expect(
      activityInsideScope(
        { id: activityId, plan_date: '2026-12-08', local_hour: 19 },
        activityScope,
      ),
    ).toBe(true);
    expect(
      activityInsideScope({ id: activityId, plan_date: '2026-12-08', local_hour: 9 }, dayScope),
    ).toBe(false);
    expect(
      activityInsideScope({ id: activityId, plan_date: '2026-12-07', local_hour: 13 }, morning),
    ).toBe(false);
    expect(
      activityInsideScope({ id: activityId, plan_date: '2026-12-07', local_hour: null }, morning),
    ).toBe(false);
    expect(sessionForHour(11)).toBe('MORNING');
    expect(sessionForHour(12)).toBe('AFTERNOON');
    expect(sessionForHour(18)).toBe('EVENING');
  });
  it('keeps manually named colors but rejects malformed or duplicate HEX', () => {
    expect(colors([{ name_vi: '  Trắng ', hex: '#ffffff' }])).toEqual([
      { name_vi: 'Trắng', hex: '#FFFFFF' },
    ]);
    expect(() => colors([{ name_vi: 'Trắng', hex: '#fff' }])).toThrow('VALIDATION_FAILED');
    expect(() =>
      colors([
        { name_vi: 'Trắng', hex: '#FFFFFF' },
        { name_vi: 'Khác', hex: '#ffffff' },
      ]),
    ).toThrow('VALIDATION_FAILED');
    expect(() => colors([{ name_vi: 'Trắng', hex: '#FFFFFF', verified: true }])).toThrow(
      'VALIDATION_FAILED',
    );
  });
  it('requires explicit provenance for organizer asserted mandatory constraints', () => {
    expect(
      constraints([
        {
          type: 'REQUIRED_COLOR',
          color_id: 'white',
          verified: true,
          source_url: 'https://venue.example/rules',
        },
      ]),
    ).toHaveLength(1);
    expect(() =>
      constraints([
        {
          type: 'REQUIRED_COLOR',
          color_id: 'white',
          verified: false,
          source_url: 'https://venue.example/rules',
        },
      ]),
    ).toThrow('VALIDATION_FAILED');
    expect(() =>
      constraints([{ type: 'FORBIDDEN_COLOR', color_id: 'black', verified: true }]),
    ).toThrow('VALIDATION_FAILED');
  });
  it('does not allow an edited suggestion to bypass mandatory colors or garment instructions', () => {
    const palette = [
      { id: 'white', hex: '#FFFFFF' },
      { id: 'black', hex: '#111111' },
    ];
    const required = constraints([
      {
        type: 'REQUIRED_COLOR',
        color_id: 'white',
        verified: true,
        source_url: 'https://venue.example/rules',
      },
    ]);
    expect(() =>
      assertOptionConstraints(
        [{ colors: [{ name_vi: 'Đen', hex: '#111111' }], instruction: null }],
        required,
        palette,
        null,
      ),
    ).toThrow('VALIDATION_FAILED');
    expect(() =>
      assertOptionConstraints(
        [{ colors: [{ name_vi: 'Trắng', hex: '#FFFFFF' }], instruction: null }],
        required,
        palette,
        null,
      ),
    ).not.toThrow();
    const garment = constraints([
      {
        type: 'GARMENT',
        instruction: 'áo trắng',
        verified: true,
        source_url: 'https://venue.example/rules',
      },
    ]);
    expect(() =>
      assertOptionConstraints(
        [{ colors: [{ name_vi: 'Trắng', hex: '#FFFFFF' }], instruction: null }],
        garment,
        palette,
        null,
      ),
    ).toThrow('VALIDATION_FAILED');
    expect(() =>
      assertOptionConstraints(
        [{ colors: [{ name_vi: 'Trắng', hex: '#FFFFFF' }], instruction: 'Mỗi người mặc áo trắng' }],
        garment,
        palette,
        null,
      ),
    ).not.toThrow();
  });
  it('validates a real future deadline and caps polls at thirty days', () => {
    const now = Date.parse('2026-12-07T00:00:00Z');
    expect(futureDeadline('2026-12-07T01:00:00Z', now)).toBe('2026-12-07T01:00:00.000Z');
    expect(() => futureDeadline('2026-12-07T00:00:00Z', now)).toThrow('VALIDATION_FAILED');
    expect(() => futureDeadline('2027-01-07T00:00:00Z', now)).toThrow('VALIDATION_FAILED');
  });
});

describe('dresscode electorate and category grounding', () => {
  it('retains research features while removing itinerary identities and precise locations', () => {
    const context = {
      scope_type: 'ACTIVITY',
      target_id: activityId,
      plan_date: '2026-12-07',
      session: null,
      activities: [
        {
          id: activityId,
          title: 'Điểm riêng tư của nhóm',
          category: 'museum',
          activity_type: 'MUSEUM',
          environment: 'INDOOR',
          plan_date: '2026-12-07',
          latitude: 16.123456,
          longitude: 108.123456,
          provider_place_id: 'private-place-key',
        },
      ],
    };
    const breakdown = [
      {
        activity_id: activityId,
        plan_date: '2026-12-07',
        category: 'museum',
        environment: 'INDOOR',
        alpha: 1,
        d: 0.875,
        w: null,
        weather_used: false,
        weather_provenance: {
          tag: 'COLD',
          source: 'OPEN_METEO',
          fetched_at: '2026-12-07T00:00:00Z',
          forecast_date: '2026-12-07',
        },
      },
    ];
    const color = {
      id: 'black',
      features: { d: 0.875, w: null, weather_coverage: 0 },
      per_activity_breakdown: breakdown,
    };
    const saved = researchSnapshot(
      context,
      { model: { beta_d: 2 / 3, beta_w: 1 / 3 }, per_activity_breakdown: breakdown },
      color,
      { ...color, id: 'white' },
      'a'.repeat(64),
    );
    const json = JSON.stringify(saved);
    for (const sensitive of [
      activityId,
      '2026-12-07',
      'Điểm riêng tư',
      '16.123456',
      '108.123456',
      'private-place-key',
    ])
      expect(json).not.toContain(sensitive);
    expect(saved.activities[0]).toMatchObject({
      activity_alias: 'a1',
      day_group: 'd1',
      category: 'museum',
    });
    expect(saved.color_a.features).toEqual(color.features);
    expect(saved.per_activity_breakdown[0]).toMatchObject({
      category: 'museum',
      d: 0.875,
      weather_provenance: { tag: 'COLD', source: 'OPEN_METEO' },
    });
  });
  it('resolves active decisions in activity/session/day/trip specificity order', () => {
    const activity = { id: activityId, plan_date: '2026-12-07', local_hour: 14 };
    expect(effectiveScopeKeys(activity)).toEqual([
      `ACTIVITY:${activityId}`,
      'SESSION:2026-12-07:AFTERNOON',
      'DAY:2026-12-07',
      'TRIP',
    ]);
    const confirmed = new Map([
      ['TRIP', 'trip-decision'],
      ['DAY:2026-12-07', 'day-decision'],
    ]);
    expect(
      effectiveScopeKeys(activity)
        .map((key) => confirmed.get(key))
        .find(Boolean),
    ).toBe('day-decision');
    expect(effectiveScopeKeys({ ...activity, plan_date: null, local_hour: null })).toEqual([
      `ACTIVITY:${activityId}`,
      'TRIP',
    ]);
  });
  it('excludes members who left before closing and explicitly represents ties and no votes', () => {
    const tied = tallyVotes(
      ['white', 'black'],
      [
        { member_id: 'owner', option_id: 'white' },
        { member_id: 'member', option_id: 'black' },
        { member_id: 'left', option_id: 'black' },
      ],
      new Set(['owner', 'member']),
    );
    expect(tied.counts).toEqual({ white: 1, black: 1 });
    expect(tied.tied).toBe(true);
    expect(tied.winning_option_ids).toEqual(['white', 'black']);
    expect(tallyVotes(['white', 'black'], [], new Set()).winning_option_ids).toEqual([]);
  });
  it('grounds category in server saved place metadata before a broad activity type', () => {
    expect(
      categoryForActivity({
        activity_type: 'SIGHTSEEING',
        metadata: { categories: ['tourism.museum'] },
      }),
    ).toBe('museum');
    expect(categoryForActivity({ activity_type: 'BEACH', metadata: {} })).toBe('beach');
    expect(categoryForActivity({ activity_type: 'Something custom', metadata: {} })).toBe('other');
  });
});
