import { describe, expect, it } from 'vitest';
import { SEED_COLORS, SEED_CONTEXT_EVIDENCE, SEED_SOURCES, SEED_WEATHER_EVIDENCE } from './palette';
import {
  BASE_MODEL,
  evidenceScore,
  parseRankingContext,
  rankDresscode,
  type Catalogue,
  type RankingActivity,
  type RankingContext,
} from './ranking';
import { reviewPairwiseModel, type PairwiseComparison } from './pairwise';

const now = new Date('2026-12-07T03:00:00Z');
const catalogue: Catalogue = {
  colors: SEED_COLORS,
  sources: SEED_SOURCES,
  context_evidence: SEED_CONTEXT_EVIDENCE,
  weather_evidence: SEED_WEATHER_EVIDENCE,
  model: BASE_MODEL,
};
function activity(
  id: string,
  category: string,
  minutes: number | null,
  extra: Partial<RankingActivity> = {},
): RankingActivity {
  return {
    id,
    category,
    activity_type: 'VISIT',
    plan_date: '2026-12-08',
    environment: 'INDOOR',
    ...(minutes === null
      ? {}
      : {
          starts_at: '2026-12-08T00:00:00Z',
          ends_at: new Date(Date.parse('2026-12-08T00:00:00Z') + minutes * 60_000).toISOString(),
        }),
    ...extra,
  };
}
const weather = {
  tag: 'HOT_SUNNY',
  source: 'OPEN_METEO',
  fetched_at: now.toISOString(),
  forecast_date: '2026-12-08',
  stale: false,
  is_mock: false,
};
const context = (
  activities: RankingActivity[],
  extra: Partial<RankingContext> = {},
): RankingContext => ({
  scope_type: 'SESSION',
  activities,
  ...extra,
});

describe('dresscode evidence catalogue', () => {
  it('covers exactly 35 categories and retains distinct HEX identities and source review state', () => {
    expect(new Set(SEED_CONTEXT_EVIDENCE.map((e) => e.context_key)).size).toBe(35);
    expect(SEED_COLORS.every((c) => /^#[0-9A-F]{6}$/.test(c.hex))).toBe(true);
    expect(SEED_SOURCES.every((s) => s.status === 'needs_review' && s.reviewed_at === null)).toBe(
      true,
    );
    expect(SEED_SOURCES.some((s) => s.source_url === null)).toBe(true);
    expect(SEED_COLORS.find((c) => c.id === 'cream')?.hex).not.toBe(
      SEED_COLORS.find((c) => c.id === 'ivory')?.hex,
    );
  });
  it('uses ordinal evidence strength and the best source without double counting', () => {
    const e = SEED_CONTEXT_EVIDENCE.find(
      (r) => r.context_key === 'museum' && r.color_id === 'black',
    )!;
    expect(evidenceScore([e]).score).toBe(0.875);
    expect(evidenceScore([e, e]).score).toBe(0.875);
    expect(evidenceScore([]).score).toBe(0.5);
  });
});

describe('dresscode scoring', () => {
  it('scores grounded outdoor weather with the common D-W gate and up to two alternatives', () => {
    const result = rankDresscode(
      context([activity('a', 'museum', 60, { environment: 'OUTDOOR', weather })]),
      catalogue,
      now,
    );
    expect(result.status).toBe('READY');
    expect(result.alternatives).toHaveLength(2);
    const white = result.ranking.find((r) => r.id === 'white')!;
    const black = result.ranking.find((r) => r.id === 'black')!;
    expect(white.score_index).toBeCloseTo(((2 / 3) * 0.5 + (1 / 3) * 1) * 100, 6);
    expect(black.per_activity_breakdown[0]!.w).toBe(0.5);
    expect(result.ranking.every((r) => r.per_activity_breakdown[0]!.weather_used)).toBe(true);
    expect(result.warnings).toContain('SOURCE_EVIDENCE_NEEDS_REVIEW');
    expect(result.score_semantics).toContain('NOT_PROBABILITY');
  });
  it('uses D only indoors even when weather exists and for stale or mock forecasts', () => {
    for (const changes of [
      { environment: 'INDOOR' as const, weather },
      { environment: 'OUTDOOR' as const, weather: { ...weather, stale: true } },
      { environment: 'OUTDOOR' as const, weather: { ...weather, is_mock: true } },
    ]) {
      const result = rankDresscode(context([activity('a', 'museum', 60, changes)]), catalogue, now);
      expect(result.primary_color?.id).toBe('black');
      expect(result.primary_color?.score_index).toBe(87.5);
      expect(result.per_activity_breakdown[0]).toMatchObject({
        beta_d: 1,
        beta_w: 0,
        weather_used: false,
      });
    }
  });
  it('warns on missing weather and never invents a sunny forecast', () => {
    const result = rankDresscode(
      context([activity('a', 'park', 60, { environment: 'OUTDOOR' })]),
      catalogue,
      now,
    );
    expect(result.missing_data).toContain('WEATHER:a');
    expect(result.per_activity_breakdown[0]).toMatchObject({ weather_used: false });
  });
  it('aggregates museum/cafe/park by 60/30/90 minutes and keeps unseen evidence neutral', () => {
    const result = rankDresscode(
      context([
        activity('museum', 'museum', 60),
        activity('cafe', 'cafe', 30),
        activity('park', 'park', 90),
      ]),
      catalogue,
      now,
    );
    const black = result.ranking.find((r) => r.id === 'black')!;
    expect(black.per_activity_breakdown.map((b) => b.alpha)).toEqual([0.33333333, 0.16666667, 0.5]);
    expect(black.score_index).toBeCloseTo((0.875 / 3 + 0.5 / 6 + 0.5 / 2) * 100, 6);
    expect(black.coverage).toBeCloseTo(1 / 3, 7);
    expect(black.per_activity_breakdown[1]).toMatchObject({ d: 0.5, evidence_found: false });
  });
  it('aggregates active days equally before ranking instead of weighting long days globally', () => {
    const result = rankDresscode(
      context(
        [
          activity('long', 'gallery', 600),
          activity('short', 'beach', 30, { plan_date: '2026-12-09' }),
          activity('hotel', 'accommodation', 1000, {
            activity_type: 'STAY',
            plan_date: '2026-12-10',
          }),
        ],
        { scope_type: 'TRIP' },
      ),
      catalogue,
      now,
    );
    const black = result.ranking.find((r) => r.id === 'black')!;
    expect(black.per_activity_breakdown.map((b) => b.alpha)).toEqual([0.5, 0.5]);
    expect(black.score_index).toBe(75);
    expect(result.warnings).toContain('PASSIVE_ACTIVITIES_EXCLUDED');
  });
  it('declares partial-duration fallback and all-missing equal weights', () => {
    const partial = rankDresscode(
      context([activity('a', 'museum', 120), activity('b', 'cafe', null)]),
      catalogue,
      now,
    );
    expect(partial.warnings).toContain('PARTIAL_DURATION_DEFAULT_60_MINUTES');
    expect(partial.per_activity_breakdown.map((b) => b.alpha)).toEqual([0.66666667, 0.33333333]);
    const missing = rankDresscode(
      context([activity('a', 'museum', null), activity('b', 'cafe', null)]),
      catalogue,
      now,
    );
    expect(missing.warnings).toContain('DURATION_MISSING_EQUAL_WEIGHTS');
    expect(missing.per_activity_breakdown.map((b) => b.alpha)).toEqual([0.5, 0.5]);
  });
  it('returns manual resolution for conflicting, unverified or garment constraints', () => {
    const base = { verified: true, source_url: 'https://example.org/venue-rules' };
    const constraints = [
      [
        { ...base, type: 'REQUIRED_COLOR' as const, color_id: 'white' },
        { ...base, type: 'FORBIDDEN_COLOR' as const, color_id: 'white' },
      ],
      [{ ...base, type: 'GARMENT' as const, instruction: 'Áo trắng' }],
      [{ ...base, type: 'REQUIRED_COLOR' as const, color_id: 'white', verified: false }],
    ];
    for (const c of constraints) {
      const result = rankDresscode(
        context([activity('a', 'museum', 60)], { constraints: c }),
        catalogue,
        now,
      );
      expect(result.status).toBe('REQUIRE_MANUAL_RESOLUTION');
      expect(result.primary_color).toBeNull();
    }
  });
  it('enforces a sourced required color and never emits a forbidden candidate', () => {
    const result = rankDresscode(
      context([activity('a', 'museum', 60)], {
        constraints: [
          {
            type: 'REQUIRED_COLOR',
            color_id: 'red',
            verified: true,
            source_url: 'https://example.org/rules',
          },
        ],
      }),
      catalogue,
      now,
    );
    expect(result.ranking.map((r) => r.id)).toEqual(['red']);
  });
  it('keeps deterministic ranking independent of activity and evidence enumeration', () => {
    const a = activity('a', 'museum', 60),
      b = activity('b', 'cafe', 60);
    const one = rankDresscode(context([a, b]), catalogue, now);
    const two = rankDresscode(
      context([b, a]),
      { ...catalogue, context_evidence: [...catalogue.context_evidence].reverse() },
      now,
    );
    expect(one.ranking.map((r) => [r.id, r.score_index])).toEqual(
      two.ranking.map((r) => [r.id, r.score_index]),
    );
  });
  it('does not treat retired sources as usable evidence', () => {
    const retired = {
      ...catalogue,
      sources: catalogue.sources.map((s) => ({ ...s, status: 'retired' as const })),
    };
    const result = rankDresscode(context([activity('a', 'museum', 60)]), retired, now);
    expect(result.ranking.every((r) => r.score_index === 50 && r.coverage === 0)).toBe(true);
  });
  it('retains unscheduled activities in one explicitly undated group without weather', () => {
    const parsed = parseRankingContext({
      scope_type: 'TRIP',
      activities: [{ ...activity('a', 'museum', null), plan_date: null }],
    });
    const result = rankDresscode(parsed, catalogue, now);
    expect(result.status).toBe('READY');
    expect(result.missing_data).toContain('SCHEDULE:a');
    expect(result.warnings).toContain('UNDATED_ACTIVITIES_GROUPED');
    expect(result.per_day_breakdown[0]).toMatchObject({ plan_date: 'UNDATED', day_weight: 1 });
  });
  it('validates dates, duplicate activities, scope and malformed feature inputs', () => {
    expect(() =>
      parseRankingContext({
        scope_type: 'TRIP',
        activities: [{ ...activity('a', 'museum', 60), plan_date: '2026-02-30' }],
      }),
    ).toThrow();
    expect(() =>
      parseRankingContext({
        scope_type: 'TRIP',
        activities: [activity('a', 'museum', 60), activity('a', 'cafe', 60)],
      }),
    ).toThrow();
    expect(() => parseRankingContext({ scope_type: 'BAD', activities: [] })).toThrow();
  });
});

function comparison(i: number): PairwiseComparison {
  return {
    id: String(i),
    participant_hash: i.toString(16).padStart(64, '0'),
    trip_hash: (1000 + i).toString(16).padStart(64, '0'),
    created_at: '2026-12-06T03:00:00Z',
    category: ['museum', 'cafe', 'park'][i % 3]!,
    weather_tag: i % 2 ? 'HOT_SUNNY' : 'COLD',
    environment: i % 2 ? 'OUTDOOR' : 'INDOOR',
    a: { d: (i % 7) / 7, w: (i % 11) / 11 },
    b: { d: ((i + 3) % 7) / 7, w: ((i + 4) % 11) / 11 },
    chosen: i % 3 ? 'A' : 'B',
  };
}
describe('pairwise model review', () => {
  it('requires 200 valid independent feedback records, diversity and a 30-day review interval', () => {
    expect(reviewPairwiseModel([], { now }).reason).toBe('NEED_200_VALID_COMPARISONS');
    const rows = Array.from({ length: 220 }, (_, i) => comparison(i + 1));
    expect(
      reviewPairwiseModel(rows, { now, last_reviewed_at: new Date('2026-12-01') }).reason,
    ).toBe('REVIEW_INTERVAL_30_DAYS');
    expect(
      reviewPairwiseModel(
        rows.map((r) => ({ ...r, category: 'museum' })),
        { now },
      ).reason,
    ).toBe('INSUFFICIENT_CONTEXT_DIVERSITY');
    const connected = rows.map((r) => ({ ...r, trip_hash: 'a'.repeat(64) }));
    expect(reviewPairwiseModel(connected, { now }).reason).toBe('INSUFFICIENT_INDEPENDENT_GROUPS');
  });
  it('never activates or approves a fitted model even when validation improves', () => {
    const rows = Array.from({ length: 240 }, (_, i) => {
      const r = comparison(i + 1);
      return { ...r, chosen: r.a.w > r.b.w ? ('A' as const) : ('B' as const) };
    });
    const result = reviewPairwiseModel(rows, { now });
    expect(result.status).toBe('PENDING_APPROVAL');
    expect(result.is_active).toBe(false);
    expect(result.approved_at).toBeNull();
    expect(result).toMatchObject({ split_policy: 'CONNECTED_PARTICIPANT_AND_TRIP_GROUPS' });
    if ('beta_d' in result) expect(result.beta_d + result.beta_w).toBeCloseTo(1);
  });
});
