import { describe, expect, it } from 'vitest';
import { TripError } from '../trip-common';
import {
  evaluateConceptVisit,
  ACTIVE_CONCEPT_CATALOG,
  normalizeOutfitVisit,
  recommendOutfits,
  type OutfitActivityContext,
} from './concept-recommendation';
import { fillMissingOutfitContext } from './outfit-preview';

const FIRST = '11111111-1111-4111-8111-111111111111';
const SECOND = '22222222-2222-4222-8222-222222222222';
const OUTSIDE = '33333333-3333-4333-8333-333333333333';
const activity = (overrides: Partial<OutfitActivityContext> = {}): OutfitActivityContext => ({
  id: FIRST,
  activity_type: 'SIGHTSEEING',
  provider: null,
  provider_place_id: null,
  metadata: {},
  ...overrides,
});

function rejects(work: () => unknown, reason?: string) {
  let caught: unknown;
  try {
    work();
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(TripError);
  expect(caught).toMatchObject({ code: 'VALIDATION_FAILED', status: 400 });
  if (reason) expect((caught as TripError).details).toMatchObject({ reason });
}

describe('missing outfit context preview', () => {
  it('fills only the requested missing facts and leaves other occurrences unchanged', () => {
    const first = activity({ metadata: { attribution: 'Saved place' } });
    const second = activity({ id: SECOND, name: 'Another saved occurrence' });
    const updates = [
      {
        activity_id: FIRST,
        place_type_tags: ['old_town', 'heritage_site'],
        planned_duration_hours: 1.5,
        visit_time_band: 'evening',
        plan_date: '2026-12-09',
      },
    ];
    const result = fillMissingOutfitContext([first, second], updates);
    expect(result[0]).toMatchObject({
      place_type_tags: ['old_town', 'heritage_site'],
      planned_duration_hours: 1.5,
      visit_time_band: 'evening',
      plan_date: '2026-12-09',
      metadata: { attribution: 'Saved place' },
    });
    expect(result[1]).toEqual(second);
    expect(first).not.toHaveProperty('walking_level');
    expect(first).not.toHaveProperty('place_type_tags');
    updates[0]!.place_type_tags.push('cafe');
    expect(result[0]!.place_type_tags).toEqual(['old_town', 'heritage_site']);
  });

  it('accepts an omitted/empty preview and returns copies without altering saved records', () => {
    const first = activity();
    const input = [first];
    for (const raw of [undefined, []]) {
      const result = fillMissingOutfitContext(input, raw);
      expect(result).toEqual(input);
      expect(result).not.toBe(input);
      expect(result[0]).not.toBe(first);
    }
  });

  it.each([
    ['place_type_tags', ['cafe'], { place_type_tags: ['old_town'] }],
    ['planned_duration_hours', 1, { planned_duration_hours: 1 }],
    ['visit_time_band', 'morning', { visit_time_band: 'morning' }],
    ['plan_date', '2026-12-10', { plan_date: '2026-12-09' }],
  ] as const)(
    'rejects replacing a known %s, even with an equivalent value',
    (field, value, saved) => {
      rejects(
        () =>
          fillMissingOutfitContext(
            [activity(saved)],
            [
              {
                activity_id: FIRST,
                [field]: value,
              },
            ],
          ),
        'VISIT_CONTEXT_ALREADY_KNOWN',
      );
    },
  );

  it('treats normalized saved categories, schedule duration and local hour as known', () => {
    const cases: { saved: Partial<OutfitActivityContext>; update: Record<string, unknown> }[] = [
      {
        saved: { metadata: { categories: ['old_quarter'] } },
        update: { place_type_tags: ['cafe'] },
      },
      {
        saved: {
          starts_at: '2026-12-09T01:00:00Z',
          ends_at: '2026-12-09T03:00:00Z',
        },
        update: { planned_duration_hours: 1 },
      },
      { saved: { duration_minutes: 90 }, update: { planned_duration_hours: 1 } },
      { saved: { local_hour: 20 }, update: { visit_time_band: 'morning' } },
    ];
    for (const { saved, update } of cases)
      rejects(
        () =>
          fillMissingOutfitContext(
            [activity(saved)],
            [
              {
                activity_id: FIRST,
                ...update,
              },
            ],
          ),
        'VISIT_CONTEXT_ALREADY_KNOWN',
      );
  });

  it('allows confirmation when saved values are actually unknown or invalid', () => {
    const result = fillMissingOutfitContext(
      [activity({ place_type_tags: [], planned_duration_hours: 0 })],
      [
        {
          activity_id: FIRST,
          place_type_tags: ['cafe'],
          planned_duration_hours: 1,
        },
      ],
    );
    expect(normalizeOutfitVisit(result[0]!)).toMatchObject({
      place_type_tags: ['cafe'],
      planned_duration_hours: 1,
    });
  });

  it('rejects duplicate occurrences, invalid UUIDs and occurrences outside the selected scope', () => {
    rejects(
      () =>
        fillMissingOutfitContext(
          [activity()],
          [
            { activity_id: FIRST, planned_duration_hours: 1 },
            { activity_id: FIRST, place_type_tags: ['cafe'] },
          ],
        ),
      'DUPLICATE_VISIT_CONTEXT',
    );
    rejects(
      () =>
        fillMissingOutfitContext(
          [activity()],
          [{ activity_id: OUTSIDE, planned_duration_hours: 1 }],
        ),
      'ACTIVITY_OUTSIDE_SCOPE',
    );
    for (const activity_id of [undefined, null, '', 'not-a-uuid', 1])
      rejects(() =>
        fillMissingOutfitContext([activity()], [{ activity_id, planned_duration_hours: 1 }]),
      );
  });

  it.each([null, {}, '', 1, true])('rejects a non-array context collection: %s', (raw) => {
    rejects(() => fillMissingOutfitContext([activity()], raw), 'INVALID_VISIT_CONTEXTS');
  });

  it('bounds the collection and rejects empty or malformed entries', () => {
    rejects(
      () =>
        fillMissingOutfitContext(
          [activity()],
          new Array(201).fill({
            activity_id: FIRST,
            planned_duration_hours: 1,
          }),
        ),
      'INVALID_VISIT_CONTEXTS',
    );
    rejects(
      () => fillMissingOutfitContext([activity()], [{ activity_id: FIRST }]),
      'EMPTY_VISIT_CONTEXT',
    );
    for (const entry of [null, [], 'not-an-entry', 1])
      rejects(() => fillMissingOutfitContext([activity()], [entry]));
  });

  it.each([
    'rule_status',
    'venue_rules_status',
    'dresscode_rules',
    'metadata',
    'verified_weather_band',
    'weather_source',
    'provider',
    'provider_place_id',
    'P',
    'T',
    'place_priority',
    'trend_score',
    'weather_fit',
    'ranking_context',
    'ranking',
    'as_of',
    'starts_at',
    'ends_at',
    'reference_image',
    'scope_type',
    'walking_level',
  ])('rejects forged or unsupported context field %s', (field) => {
    rejects(() =>
      fillMissingOutfitContext(
        [activity()],
        [
          {
            activity_id: FIRST,
            planned_duration_hours: 1,
            [field]: 'OK',
          },
        ],
      ),
    );
  });

  it.each([
    [],
    ['unknown_tag'],
    ['cafe', 'cafe'],
    ['cafe', 'unknown_tag'],
    ['CAFE'],
    [' cafe '],
    null,
    'cafe',
    [1],
  ])('rejects invalid or duplicate place tags %j', (place_type_tags) => {
    rejects(
      () => fillMissingOutfitContext([activity()], [{ activity_id: FIRST, place_type_tags }]),
      'INVALID_PLACE_TYPE_TAGS',
    );
  });

  it.each([1, 2, 3, 0, 4, 1.5, '1', true, null, Number.NaN])(
    'rejects the removed walking level input %s',
    (walking_level) => {
      rejects(() =>
        fillMissingOutfitContext([activity()], [{ activity_id: FIRST, walking_level }]),
      );
    },
  );

  it.each([0, -1, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, '2', true, null])(
    'requires a finite positive numeric duration: %s',
    (planned_duration_hours) => {
      rejects(
        () =>
          fillMissingOutfitContext(
            [activity()],
            [
              {
                activity_id: FIRST,
                planned_duration_hours,
              },
            ],
          ),
        'INVALID_VISIT_DURATION',
      );
    },
  );

  it.each(['morning', 'afternoon', 'evening'])(
    'accepts canonical time band %s',
    (visit_time_band) => {
      expect(
        fillMissingOutfitContext(
          [activity()],
          [
            {
              activity_id: FIRST,
              visit_time_band,
            },
          ],
        )[0]!.visit_time_band,
      ).toBe(visit_time_band);
    },
  );

  it.each(['night', 'EVENING', ' evening ', '', null, 18])(
    'rejects an invalid time band %s',
    (visit_time_band) => {
      rejects(
        () => fillMissingOutfitContext([activity()], [{ activity_id: FIRST, visit_time_band }]),
        'INVALID_VISIT_TIME',
      );
    },
  );

  it.each(['2024-02-29', '2026-12-09', '2000-02-29'])(
    'accepts real ISO calendar date %s',
    (plan_date) => {
      expect(
        fillMissingOutfitContext(
          [activity()],
          [
            {
              activity_id: FIRST,
              plan_date,
            },
          ],
        )[0]!.plan_date,
      ).toBe(plan_date);
    },
  );

  it.each([
    '2026-02-29',
    '1900-02-29',
    '2026-04-31',
    '2026-13-01',
    '2026-00-01',
    '2026-01-00',
    '2026-1-01',
    '09/12/2026',
    '2026-12-09T00:00:00Z',
    '',
    null,
  ])('rejects an impossible or noncanonical calendar date %s', (plan_date) => {
    rejects(
      () => fillMissingOutfitContext([activity()], [{ activity_id: FIRST, plan_date }]),
      'INVALID_VISIT_DATE',
    );
  });

  it('does not mutate saved metadata, even when a later update rejects the entire preview', () => {
    const metadata = Object.freeze({
      categories: Object.freeze(['other']),
      attribution: 'Original saved attribution',
      dresscode_rules: Object.freeze({ city_streetwear: Object.freeze({ status: 'BLOCK' }) }),
    });
    const first = Object.freeze(activity({ metadata }));
    const second = Object.freeze(activity({ id: SECOND }));
    const before = structuredClone([first, second]);
    rejects(
      () =>
        fillMissingOutfitContext(
          [first, second],
          [
            { activity_id: FIRST, planned_duration_hours: 1 },
            { activity_id: SECOND, planned_duration_hours: 0 },
          ],
        ),
      'INVALID_VISIT_DURATION',
    );
    expect([first, second]).toEqual(before);
    const [preview] = fillMissingOutfitContext(
      [first],
      [
        {
          activity_id: FIRST,
          place_type_tags: ['city_street'],
          planned_duration_hours: 1,
          plan_date: '2026-12-09',
        },
      ],
    );
    expect(preview!.metadata).toBe(metadata);
    expect([first, second]).toEqual(before);
  });

  it('cannot bypass a persisted pair BLOCK by filling missing context', () => {
    const saved = activity({
      metadata: { dresscode_rules: { city_streetwear: { status: 'BLOCK' } } },
    });
    const [preview] = fillMissingOutfitContext(
      [saved],
      [
        {
          activity_id: FIRST,
          place_type_tags: ['city_street'],
          planned_duration_hours: 1,
          plan_date: '2026-12-09',
        },
      ],
    );
    const blocked = ACTIVE_CONCEPT_CATALOG.find((item) => item.id === 'city_streetwear')!;
    expect(evaluateConceptVisit(blocked, normalizeOutfitVisit(preview!)).normal_status).toBe(
      'blocked',
    );
    const result = recommendOutfits([preview!], 'ACTIVITY', { as_of: '2026-12-10' });
    expect(result.outfits.some((item) => item.id === blocked.id)).toBe(false);
    expect(result.outfits.length).toBeGreaterThan(0);
    expect(result.outfits.every((item) => item.review_required)).toBe(true);
    expect(saved).not.toHaveProperty('walking_level');
  });
});
