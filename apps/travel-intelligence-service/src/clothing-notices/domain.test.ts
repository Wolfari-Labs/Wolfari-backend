import { describe, expect, it } from 'vitest';
import {
  ACTIVE_BASE_IDS,
  ACTIVE_COMPOSITE_IDS,
  RETIRED_IDS,
  RULES,
  classifyExposure,
  resolvePlaceCategory,
  validStamp,
  validateRules,
} from './domain';

describe('clothing notice v2.1 configuration', () => {
  it('loads all 35 categories, 21 base rules and 3 active composites without retired references', () => {
    expect(Object.keys(RULES.categories)).toHaveLength(35);
    expect(RULES.base_rules).toHaveLength(21);
    expect(RULES.composite_rules).toHaveLength(3);
    expect(RULES.retired).toEqual(RETIRED_IDS);
    const activeReferences = [
      ...RULES.base_rules.map((rule) => rule.id),
      ...RULES.composite_rules.flatMap((rule) => [rule.id, ...rule.requires!, ...rule.supersedes]),
      ...Object.values(RULES.categories).flatMap((entry) => entry.rules),
    ];
    expect(activeReferences.some((id) => (RETIRED_IDS as readonly string[]).includes(id))).toBe(
      false,
    );
    expect(RULES.base_rules.map((rule) => rule.id)).toEqual(ACTIVE_BASE_IDS);
    expect(RULES.composite_rules.map((rule) => rule.id)).toEqual(ACTIVE_COMPOSITE_IDS);
    expect(Object.isFrozen(RULES.thresholds)).toBe(true);
  });

  it.each([
    ['retired category rule', (c: typeof RULES) => c.categories.beach!.rules.push('A14_SWIM_VIS')],
    ['missing category', (c: typeof RULES) => delete c.categories.museum],
    ['unknown active rule', (c: typeof RULES) => (c.base_rules[0]!.id = 'C99_UNKNOWN')],
    ['changed limit', (c: typeof RULES) => (c.visible_limit = 4)],
    ['bad probability', (c: typeof RULES) => (c.thresholds.rain_probability_min = 60)],
    ['bad threshold', (c: typeof RULES) => (c.thresholds.uv_min = Number.NaN)],
    ['temperature bounds', (c: typeof RULES) => (c.thresholds.cold_feels_like_c_max = 40)],
    [
      'missing daily template',
      (c: typeof RULES) => delete c.base_rules.find((r) => r.id === 'W01_UV')!.daily_message,
    ],
    ['mandatory advice', (c: typeof RULES) => (c.base_rules[0]!.advice_type = 'CONDITIONAL')],
    ['cycle', (c: typeof RULES) => c.base_rules[0]!.supersedes.push('C01_TEMPLE')],
    ['duplicate rule', (c: typeof RULES) => c.base_rules.push(c.base_rules[0]!)],
  ])('rejects invalid configuration: %s', (_name, modify) => {
    const config = structuredClone(RULES);
    modify(config);
    expect(() => validateRules(config)).toThrow('CLOTHING_NOTICE_RULES_INVALID');
  });

  it('accepts a separately version-controlled threshold adjustment without changing old color settings', () => {
    const config = structuredClone(RULES);
    config.thresholds.rain_probability_min = 0.7;
    expect(validateRules(config).thresholds.rain_probability_min).toBe(0.7);
    expect(RULES.thresholds.rain_probability_min).toBe(0.6);
  });
});

describe('place category and exposure provenance', () => {
  it('accepts only an unambiguous canonical category, never action types or provider suffix guesses', () => {
    expect(resolvePlaceCategory([' BEACH ', 'beach'])).toEqual({ category: 'beach' });
    expect(resolvePlaceCategory(['SWIMMING', 'tourism.temple'])).toEqual({
      category: null,
      warning: 'CATEGORY_UNAVAILABLE',
    });
    expect(resolvePlaceCategory(['temple', 'beach'])).toEqual({
      category: null,
      warning: 'CATEGORY_AMBIGUOUS',
    });
    expect(resolvePlaceCategory(undefined).category).toBeNull();
    expect(resolvePlaceCategory(['unrecognized', 'museum'])).toEqual({ category: 'museum' });
  });

  it('keeps mixed/unknown unresolved and gives indoor evidence veto precedence', () => {
    expect(classifyExposure('temple')).toBe('MIXED');
    expect(classifyExposure(null)).toBe('UNKNOWN');
    expect(classifyExposure('park')).toBe('OUTDOOR');
    expect(classifyExposure('park', true)).toBe('INDOOR');
    expect(classifyExposure('museum', false)).toBe('INDOOR');
    expect(classifyExposure('temple', false)).toBe('OUTDOOR');
    expect(classifyExposure('other', null)).toBe('UNKNOWN');
  });

  it('does not accept rollover calendar timestamps as valid source data', () => {
    expect(validStamp('2026-02-31T00:00:00Z')).toBe(false);
    expect(validStamp('2026-12-08T24:00:00Z')).toBe(false);
    expect(validStamp('2026-12-08T08:00:00+07:00')).toBe(true);
  });
});
