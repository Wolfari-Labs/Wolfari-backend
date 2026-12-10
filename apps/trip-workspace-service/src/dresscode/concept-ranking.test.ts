import { describe, expect, it } from 'vitest';
import {
  CONCEPT_RANKING_WEIGHTS,
  calculateConceptRankingScore,
  type ConceptRankingFactors,
} from './concept-ranking';

const validFactors: ConceptRankingFactors = {
  place_priority: 0.8,
  trend_score: 0.6,
  weather_fit: 0.9,
};

const calculateUnknown = (overrides: Record<string, unknown>) =>
  calculateConceptRankingScore({
    ...validFactors,
    ...overrides,
  } as unknown as ConceptRankingFactors);

describe('configured concept ranking score', () => {
  it('keeps the agreed weights immutable', () => {
    expect(CONCEPT_RANKING_WEIGHTS).toEqual({
      place_priority: 0.5,
      trend_score: 0.3,
      weather_fit: 0.2,
    });
    expect(Object.isFrozen(CONCEPT_RANKING_WEIGHTS)).toBe(true);
  });

  it.each([
    ['Áo dài', 1, 0.6, 0.9, 0.86],
    ['Vintage Casual', 0.9, 0.8, 0.9, 0.87],
    ['Clean Fit', 0.7, 0.9, 0.9, 0.8],
  ] as const)(
    'calculates the illustrative %s score',
    (_, place_priority, trend_score, weather_fit, expected) => {
      expect(
        calculateConceptRankingScore({ place_priority, trend_score, weather_fit }),
      ).toBeCloseTo(expected, 12);
    },
  );

  it.each([
    ['Áo dài', 1, 0.6, 0.85],
    ['Vintage Casual', 0.9, 0.8, 0.8625],
    ['Clean Fit', 0.7, 0.9, 0.775],
  ] as const)(
    'renormalizes the illustrative %s score when weather is absent',
    (_, place_priority, trend_score, expected) => {
      for (const weather_fit of [null, undefined]) {
        expect(
          calculateConceptRankingScore({ place_priority, trend_score, weather_fit }),
        ).toBeCloseTo(expected, 12);
      }
      expect(calculateConceptRankingScore({ place_priority, trend_score })).toBeCloseTo(
        expected,
        12,
      );
    },
  );

  it('accepts zero as a real score, including known weather that is completely unsuitable', () => {
    expect(
      calculateConceptRankingScore({ place_priority: 0, trend_score: 0, weather_fit: 0 }),
    ).toBe(0);
    expect(calculateConceptRankingScore({ place_priority: 0, trend_score: 0 })).toBe(0);
    expect(
      calculateConceptRankingScore({ place_priority: 1, trend_score: 1, weather_fit: 0 }),
    ).toBeCloseTo(0.8, 12);
    expect(calculateConceptRankingScore({ place_priority: 1, trend_score: 1 })).toBe(1);
  });

  it('accepts the upper bound for every factor', () => {
    expect(
      calculateConceptRankingScore({ place_priority: 1, trend_score: 1, weather_fit: 1 }),
    ).toBe(1);
  });

  it.each(['place_priority', 'trend_score'] as const)(
    'requires a valid configured %s instead of creating a fallback',
    (field) => {
      for (const value of [
        null,
        undefined,
        -0.001,
        1.001,
        Number.NaN,
        Number.POSITIVE_INFINITY,
        Number.NEGATIVE_INFINITY,
        '0.5',
        true,
        {},
        [],
      ])
        expect(calculateUnknown({ [field]: value })).toBeNull();
    },
  );

  it.each([
    -0.001,
    1.001,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    Number.NEGATIVE_INFINITY,
    '0.5',
    true,
    {},
    [],
  ])('rejects invalid known weather %s instead of treating it as absent', (weather_fit) => {
    expect(calculateUnknown({ weather_fit })).toBeNull();
  });

  it('reads immutable inputs without changing their scores', () => {
    const factors = Object.freeze({ ...validFactors });
    const before = { ...factors };
    expect(calculateConceptRankingScore(factors)).toBeCloseTo(0.76, 12);
    expect(factors).toEqual(before);
  });
});
