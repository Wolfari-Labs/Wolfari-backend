import { describe, expect, it } from 'vitest';
import { CONCEPT_CATALOG_DATA } from './concept-catalog-data';
import {
  CONCEPT_RANKING_DATA,
  CONCEPT_RANKING_DATA_VERSION,
  CONCEPT_RANKING_RESEARCH_DATE,
  resolveConceptRanking,
  validateConceptRankingData,
  type ConceptRankingData,
  type ConceptRankingVisit,
} from './concept-ranking-data';

const visit = (overrides: Partial<ConceptRankingVisit> = {}): ConceptRankingVisit => ({
  provider: null,
  provider_place_id: null,
  place_type_tags: ['city_street'],
  ...overrides,
});
const resolve = (id: string, context: ConceptRankingVisit = visit(), date = '2026-12-10') =>
  resolveConceptRanking(id, context, date)!;
const revise = (edit: (data: ConceptRankingData) => void) => {
  const data = structuredClone(CONCEPT_RANKING_DATA);
  edit(data);
  return data;
};

describe('reviewed concept-ranking configuration', () => {
  it('covers all 38 known concepts with bounded editorial P and explicit unsupported T', () => {
    expect(CONCEPT_RANKING_DATA_VERSION).toContain('20261210');
    expect(CONCEPT_RANKING_RESEARCH_DATE).toBe('2026-12-10');
    expect(CONCEPT_CATALOG_DATA.concepts).toHaveLength(38);
    for (const concept of CONCEPT_CATALOG_DATA.concepts) {
      const result = resolve(
        concept.id,
        visit({ place_type_tags: concept.matching.place_type_tags }),
      );
      expect(result.place_priority).toBeGreaterThanOrEqual(0);
      expect(result.place_priority).toBeLessThanOrEqual(1);
      expect(result.trend_score).toBeGreaterThanOrEqual(0);
      expect(result.trend_score).toBeLessThanOrEqual(1);
      if (!CONCEPT_RANKING_DATA.trend_proxies.some((row) => row.concept_id === concept.id)) {
        expect(result.trend_score).toBe(0);
        expect(result.trend_status).toBe('unsupported');
        expect(result.trend_source_ids).toEqual([]);
      }
    }
  });

  it('rejects unknown concepts and malformed dates rather than fabricating factors', () => {
    expect(resolveConceptRanking('made-up-style', visit(), '2026-12-10')).toBeNull();
    for (const date of ['', 'tomorrow', '2026-2-01', '2026-02-30', '2026-12-10T00:00:00Z'])
      expect(resolveConceptRanking('minimal_casual', visit(), date)).toBeNull();
    expect(resolveConceptRanking('minimal_casual', visit(), '2028-02-29')).not.toBeNull();
  });

  it('keeps P independent of binary tag eligibility', () => {
    const baseline = resolve('city_streetwear');
    expect(baseline.place_priority).toBe(0.5);
    expect(baseline.priority_basis).toBe('baseline');
    const practical = resolve(
      'functional_trekking',
      visit({ place_type_tags: ['mountain_trail'] }),
    );
    expect(practical.place_priority).toBe(0.85);
    expect(practical.priority_basis).toBe('practical');
    expect(
      resolve('functional_trekking', visit({ place_type_tags: ['forest'] })).place_priority,
    ).toBe(0.5);
  });

  it('takes the strongest relevant authored tag preference without adding tag/source counts', () => {
    const oneTag = resolve('mediterranean_linen', visit({ place_type_tags: ['beach'] }));
    const manyTags = resolve(
      'mediterranean_linen',
      visit({ place_type_tags: ['beach', 'coastal_town', 'beach', 'resort', 'cafe'] }),
    );
    expect(manyTags).toEqual(oneTag);
    expect(manyTags.place_priority).toBe(0.85);
    const multipleRows = resolve(
      'retro_vintage',
      visit({ place_type_tags: ['old_town', 'european_architecture'] }),
    );
    expect(multipleRows.place_priority).toBe(0.7);
    expect(multipleRows.trend_score).toBe(85 / 209);
  });

  it('requires the exact saved provider identity for the Hội An cultural preference', () => {
    const context = visit({
      provider: 'WOLFARI',
      provider_place_id: 'dn-pho-co-hoi-an',
      place_type_tags: ['old_town'],
    });
    const exact = resolve('traditional_ao_dai', context);
    expect(exact.place_priority).toBe(1);
    expect(exact.priority_basis).toBe('destination');
    expect(exact.priority_source_ids).toContain('hoi-an-heritage-ao-dai');
    for (const changed of [
      { provider: 'GOOGLE' },
      { provider: 'wolfari' },
      { provider_place_id: 'Phố cổ Hội An' },
      { provider_place_id: 'dn-pho-co-hoi-an-other' },
      { provider_place_id: null },
    ])
      expect(resolve('traditional_ao_dai', { ...context, ...changed }).place_priority).toBe(0.5);
    expect(resolve('ngu_than_hue', context).priority_basis).toBe('baseline');
    expect(
      resolve('ngu_than_hue', {
        ...context,
        provider_place_id: 'hue',
        place_type_tags: ['heritage_site', 'old_town', 'temple'],
      }).place_priority,
    ).toBe(0.5);
  });

  it('never reads weather, location names, client scores or city metadata to resolve P or T', () => {
    const context = visit({ place_type_tags: ['old_town'] });
    const extraFields = {
      ...context,
      name: 'Phố cổ Hội An · Huế',
      metadata: { city: 'Hội An', place_priority: 1, trend_score: 1 },
      verified_weather_band: 'hot',
      place_priority: 1,
      trend_score: 1,
    };
    expect(resolve('traditional_ao_dai', extraFields)).toEqual(
      resolve('traditional_ao_dai', context),
    );
    expect(resolve('city_streetwear', extraFields)).toEqual(resolve('city_streetwear', context));
  });

  it('records exact research limits and only the four authored broad-group proxies', () => {
    const research = CONCEPT_RANKING_DATA.trend_research;
    expect(research.sample_size).toBe(209);
    expect(research.sampling_note).toMatch(/Convenience\/snowball/);
    expect(research.sampling_note).toMatch(/multiple/);
    expect(research.sampling_note).toMatch(/not market shares/);
    expect(research.scope_note).toContain('not trips');
    expect(research.pdf_sha256).toBe(
      '92fd0dc8058b6d5c033d72a377912d8cc54e052b612a7f54474ff8d035849fed',
    );
    expect(CONCEPT_RANKING_DATA.trend_proxies.map((row) => row.concept_id).sort()).toEqual([
      'city_streetwear',
      'minimal_casual',
      'retro_street',
      'retro_vintage',
    ]);
    expect(resolve('city_streetwear').trend_score).toBe(127 / 209);
    expect(resolve('minimal_casual').trend_score).toBe(98 / 209);
    expect(resolve('retro_vintage').trend_score).toBe(85 / 209);
    expect(resolve('retro_street').trend_score).toBe(85 / 209);
    expect(resolve('korean_casual').trend_status).toBe('unsupported');
  });

  it('does not use a paper before publication and expires its boost after the 180-day window', () => {
    expect(resolve('city_streetwear', visit(), '2026-10-07')).toMatchObject({
      trend_status: 'not_yet_published',
      trend_score: 0,
    });
    for (const date of ['2026-10-08', '2027-04-06'])
      expect(resolve('city_streetwear', visit(), date)).toMatchObject({
        trend_status: 'supported_group_proxy',
        trend_score: 127 / 209,
      });
    expect(resolve('city_streetwear', visit(), '2027-04-07')).toMatchObject({
      trend_status: 'expired',
      trend_score: 0,
    });
    expect(resolve('linen_casual', visit(), '2027-04-07').trend_status).toBe('unsupported');
  });

  it('returns independent source arrays so a consumer cannot change later results', () => {
    const first = resolve('traditional_ao_dai');
    (first.priority_source_ids as string[]).push('injected');
    const proxy = resolve('minimal_casual');
    (proxy.trend_source_ids as string[]).push('injected');
    expect(resolve('traditional_ao_dai').priority_source_ids).not.toContain('injected');
    expect(resolve('minimal_casual').trend_source_ids).not.toContain('injected');
  });

  it('validates provenance references, concepts, tag applicability and bounded values', () => {
    expect(() => validateConceptRankingData(CONCEPT_RANKING_DATA)).not.toThrow();
    const invalid: ConceptRankingData[] = [
      revise((data) => {
        data.baseline_place_priority = 1.1;
      }),
      revise((data) => {
        data.baseline_source_ids = ['unknown-source'];
      }),
      revise((data) => {
        data.tag_priorities[0]!.value = -0.1;
      }),
      revise((data) => {
        data.tag_priorities[0]!.concept_id = 'unknown-style';
      }),
      revise((data) => {
        data.tag_priorities[0]!.place_type_tags = ['unknown-tag'];
      }),
      revise((data) => {
        data.tag_priorities[0]!.place_type_tags = ['temple'];
      }),
      revise((data) => {
        data.tag_priorities[0]!.source_ids = ['unknown-source'];
      }),
      revise((data) => {
        data.destination_priorities[0]!.value = Number.NaN;
      }),
      revise((data) => {
        data.trend_proxies[0]!.respondents = 210;
      }),
      revise((data) => {
        data.trend_research.valid_through = '2027-04-07';
      }),
      revise((data) => {
        data.sources[0]!.reviewed_on = '2026-02-30';
      }),
    ];
    for (const data of invalid) expect(() => validateConceptRankingData(data)).toThrow();
  });
});
