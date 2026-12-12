import { CONCEPT_CATALOG_DATA } from './concept-catalog-data';

export const CONCEPT_RANKING_DATA_VERSION = 'place-trend-editorial-v1-20261210';
export const CONCEPT_RANKING_RESEARCH_DATE = '2026-12-10';

export type ConfiguredConceptRanking = {
  place_priority: number;
  trend_score: number;
  priority_basis: 'destination' | 'practical' | 'aesthetic' | 'baseline';
  priority_source_ids: readonly string[];
  trend_status: 'supported_group_proxy' | 'unsupported' | 'expired' | 'not_yet_published';
  trend_source_ids: readonly string[];
};

export type ConceptRankingVisit = {
  provider: string | null;
  provider_place_id: string | null;
  place_type_tags: readonly string[];
};

type RankingSource = {
  id: string;
  kind: 'editorial_policy' | 'official_destination' | 'official_tourism' | 'primary_research';
  title: string;
  url: string | null;
  reviewed_on: string;
  note: string;
};
type TagPriority = {
  concept_id: string;
  place_type_tags: readonly string[];
  value: number;
  basis: 'practical' | 'aesthetic';
  source_ids: readonly string[];
  note: string;
};
type DestinationPriority = {
  concept_id: string;
  provider: string;
  provider_place_id: string;
  value: number;
  source_ids: readonly string[];
  note: string;
};
type TrendProxy = {
  concept_id: string;
  reported_group: string;
  respondents: number;
  source_ids: readonly string[];
  note: string;
};
export type ConceptRankingData = {
  baseline_place_priority: number;
  baseline_source_ids: readonly string[];
  sources: readonly RankingSource[];
  tag_priorities: readonly TagPriority[];
  destination_priorities: readonly DestinationPriority[];
  trend_research: {
    published_on: string;
    valid_through: string;
    freshness_days: number;
    sample_size: number;
    sampling_note: string;
    scope_note: string;
    pdf_sha256: string;
  };
  trend_proxies: readonly TrendProxy[];
};

const EDITORIAL = 'wolfari-editorial-ranking-policy-v1';
const PAPER = 'ijsrm-vn-gen-z-fashion-2026';

/**
 * P values are authored preferences, not measured probabilities or scores supplied
 * by these sources. A source establishes the context; the note identifies any
 * product inference. K, duration, venue restrictions and weather remain separate.
 */
export const CONCEPT_RANKING_DATA: ConceptRankingData = {
  baseline_place_priority: 0.5,
  baseline_source_ids: [EDITORIAL],
  sources: [
    {
      id: EDITORIAL,
      kind: 'editorial_policy',
      title: 'Wolfari place-priority editorial policy',
      url: null,
      reviewed_on: CONCEPT_RANKING_RESEARCH_DATE,
      note: 'Baseline P=0.50; selected aesthetic preferences P=0.70; sourced practical-context preferences P=0.85; reviewed exact cultural association P=1.00. These numbers are product hypotheses, not validated research measurements. Unsupported trend receives no boost; it is not measured unpopularity.',
    },
    {
      id: 'hoi-an-heritage-ao-dai',
      kind: 'official_destination',
      title: 'Hội An heritage authority: Vài suy nghĩ về áo dài ở Hội An',
      url: 'https://hoianheritage.net/vi/trao-doi-chuyen-nganh/chuyen-de-nghien-cuu-trao-doi/vai-suy-nghi-ve-ao-dai-o-hoi-an-1204.html',
      reviewed_on: CONCEPT_RANKING_RESEARCH_DATE,
      note: 'Describes historical and continuing cultural-tourism associations of áo dài with Hội An. Does not prescribe an outfit score or claim áo dài belongs exclusively to Hội An.',
    },
    {
      id: 'vnat-vietnamese-etiquette',
      kind: 'official_tourism',
      title: 'Vietnam Tourism: Vietnamese etiquette for travellers',
      url: 'https://vietnam.travel/things-to-do/vietnamese-etiquette-travellers/',
      reviewed_on: CONCEPT_RANKING_RESEARCH_DATE,
      note: 'Discusses respectful dress at religious sites. Connecting the Heritage Smart concept to this practical context is editorial; no individual venue approval is implied.',
    },
    {
      id: 'vnat-cave-jungle-clothing',
      kind: 'official_tourism',
      title: 'Vietnam Tourism: Discover the kingdom of caves in Central Vietnam',
      url: 'https://vietnam.travel/things-to-do/discover-kingdom-caves-central-vietnam/',
      reviewed_on: CONCEPT_RANKING_RESEARCH_DATE,
      note: 'Recommends suitable technical clothing and trail footwear for cave and jungle expeditions. The Functional Trekking association is editorial; a trail tag does not prove a particular expedition, garment certification or safety.',
    },
    {
      id: 'vietnam-airlines-beach-linen',
      kind: 'official_tourism',
      title: 'Vietnam Airlines: Đi biển mặc gì',
      url: 'https://www.vietnamairlines.com/cn/en/plan-book/travel/travel-guide/di-bien-mac-gi',
      reviewed_on: CONCEPT_RANKING_RESEARCH_DATE,
      note: 'Suggests linen shirts and trousers or shorts for beach walks. Associating the catalog linen styles with coastal settings is editorial, independent of the actual weather at a visit.',
    },
    {
      id: 'vnat-ba-na-french-architecture',
      kind: 'official_tourism',
      title: 'Vietnam Tourism: Explore Ba Na Hills',
      url: 'https://vietnam.travel/things-to-do/explore-ba-na-hills/',
      reviewed_on: CONCEPT_RANKING_RESEARCH_DATE,
      note: 'Establishes the recreated French and European architectural context. It does not endorse Parisian Chic, vintage or royalty clothing; those associations are aesthetic product inferences, not local cultural dress.',
    },
    {
      id: PAPER,
      kind: 'primary_research',
      title: 'Factors Influencing Gen Z’s Fashion Shopping Behavior in Vietnam',
      url: 'https://ijsrm.net/index.php/ijsrm/article/view/8402',
      reviewed_on: CONCEPT_RANKING_RESEARCH_DATE,
      note: 'Published 2026-10-08. Figure 2 reports multiple-choice outfit groups selected by a sample of 209 for outings on special occasions. Convenience/snowball sampling; not a nationally representative estimate, travel preference or growth in popularity. Mapping reported broad groups to four catalog concepts is an explicit editorial proxy.',
    },
  ],
  tag_priorities: [
    {
      concept_id: 'functional_trekking',
      place_type_tags: ['mountain_trail'],
      value: 0.85,
      basis: 'practical',
      source_ids: [EDITORIAL, 'vnat-cave-jungle-clothing'],
      note: 'Practical trail-clothing association; weather and activity are not scored here.',
    },
    {
      concept_id: 'heritage_modest',
      place_type_tags: ['temple'],
      value: 0.85,
      basis: 'practical',
      source_ids: [EDITORIAL, 'vnat-vietnamese-etiquette'],
      note: 'Respectful religious-site dress context; venue rules still require a separate check.',
    },
    {
      concept_id: 'mediterranean_linen',
      place_type_tags: ['beach', 'coastal_town'],
      value: 0.85,
      basis: 'practical',
      source_ids: [EDITORIAL, 'vietnam-airlines-beach-linen'],
      note: 'Linen garment/context association, not a measured preference for Mediterranean styling.',
    },
    {
      concept_id: 'linen_casual',
      place_type_tags: ['coastal_town'],
      value: 0.85,
      basis: 'practical',
      source_ids: [EDITORIAL, 'vietnam-airlines-beach-linen'],
      note: 'Coastal linen context; does not assume heat, sunshine or an outdoor activity.',
    },
    {
      concept_id: 'retro_vintage',
      place_type_tags: ['old_town'],
      value: 0.7,
      basis: 'aesthetic',
      source_ids: [EDITORIAL],
      note: 'Authored old-town aesthetic preference, not a sourced popularity measurement.',
    },
    {
      concept_id: 'retro_vintage',
      place_type_tags: ['european_architecture'],
      value: 0.7,
      basis: 'aesthetic',
      source_ids: [EDITORIAL, 'vnat-ba-na-french-architecture'],
      note: 'Architecture is sourced; vintage wardrobe preference is an editorial inference.',
    },
    {
      concept_id: 'parisian_chic',
      place_type_tags: ['european_architecture'],
      value: 0.7,
      basis: 'aesthetic',
      source_ids: [EDITORIAL, 'vnat-ba-na-french-architecture'],
      note: 'Aesthetic association only; not a claim about local heritage or actual Parisian dress.',
    },
    {
      concept_id: 'academia_vintage',
      place_type_tags: ['museum', 'european_architecture'],
      value: 0.7,
      basis: 'aesthetic',
      source_ids: [EDITORIAL],
      note: 'Authored visual-context preference; no claim that a museum recommends this style.',
    },
    {
      concept_id: 'modern_preppy',
      place_type_tags: ['campus'],
      value: 0.7,
      basis: 'aesthetic',
      source_ids: [EDITORIAL],
      note: 'Authored campus aesthetic preference, subject to normal access and venue restrictions.',
    },
    {
      concept_id: 'cottagecore',
      place_type_tags: ['flower_garden', 'tea_hill'],
      value: 0.7,
      basis: 'aesthetic',
      source_ids: [EDITORIAL],
      note: 'Authored garden/rural visual association; no activity or photo purpose is assumed.',
    },
    {
      concept_id: 'romantic_vintage',
      place_type_tags: ['flower_garden'],
      value: 0.7,
      basis: 'aesthetic',
      source_ids: [EDITORIAL],
      note: 'Authored garden aesthetic preference, not a trend or comfort measurement.',
    },
    {
      concept_id: 'outdoor_gorpcore',
      place_type_tags: ['mountain_trail', 'forest'],
      value: 0.7,
      basis: 'aesthetic',
      source_ids: [EDITORIAL],
      note: 'Outdoor aesthetic association; does not certify fashionable garments as technical gear.',
    },
    {
      concept_id: 'camping_utility',
      place_type_tags: ['camp_site'],
      value: 0.7,
      basis: 'aesthetic',
      source_ids: [EDITORIAL],
      note: 'Authored campsite association, without certifying equipment or assuming an activity.',
    },
    {
      concept_id: 'coastal_chic',
      place_type_tags: ['beach', 'coastal_town'],
      value: 0.7,
      basis: 'aesthetic',
      source_ids: [EDITORIAL],
      note: 'Authored coastal visual association, independent of weather.',
    },
    {
      concept_id: 'resort_tropical',
      place_type_tags: ['resort', 'island'],
      value: 0.7,
      basis: 'aesthetic',
      source_ids: [EDITORIAL],
      note: 'Authored resort/island visual association; tropical weather is not inferred.',
    },
    {
      concept_id: 'nautical_casual',
      place_type_tags: ['boat', 'river_boat'],
      value: 0.7,
      basis: 'aesthetic',
      source_ids: [EDITORIAL],
      note: 'Authored nautical association; not safety equipment or permission for water sports.',
    },
    {
      concept_id: 'festival_casual',
      place_type_tags: ['festival'],
      value: 0.7,
      basis: 'aesthetic',
      source_ids: [EDITORIAL],
      note: 'Authored festival-context preference; no event attendance or trend is inferred.',
    },
    {
      concept_id: 'european_royalty',
      place_type_tags: ['european_architecture'],
      value: 0.7,
      basis: 'aesthetic',
      source_ids: [EDITORIAL, 'vnat-ba-na-french-architecture'],
      note: 'Costume/aesthetic inference only; existing special-discovery eligibility is unchanged.',
    },
    {
      concept_id: 'resort_evening',
      place_type_tags: ['resort', 'restaurant'],
      value: 0.7,
      basis: 'aesthetic',
      source_ids: [EDITORIAL],
      note: 'Authored evening-setting preference; time-band eligibility is checked separately.',
    },
    {
      concept_id: 'elegant_evening',
      place_type_tags: ['restaurant'],
      value: 0.7,
      basis: 'aesthetic',
      source_ids: [EDITORIAL],
      note: 'Authored dining-setting preference; does not infer a formal venue requirement.',
    },
  ],
  destination_priorities: [
    {
      concept_id: 'traditional_ao_dai',
      provider: 'WOLFARI',
      provider_place_id: 'dn-pho-co-hoi-an',
      value: 1,
      source_ids: [EDITORIAL, 'hoi-an-heritage-ao-dai'],
      note: 'Exact catalog identity from data/poi/danang_golden.csv; poi-catalog.ts exposes wolfari_key as WOLFARI provider_place_id. No name matching. P=1 is authored cultural priority, not measured preference.',
    },
  ],
  trend_research: {
    published_on: '2026-10-08',
    valid_through: '2027-04-06',
    freshness_days: 180,
    sample_size: 209,
    sampling_note:
      'Convenience/snowball sample; respondents could select multiple broad outfit groups. Counts are not market shares or nationally representative prevalence.',
    scope_note:
      'Outfits for outings on special occasions, not trips, all young Vietnamese people or increasing popularity. Four concept mappings below are broad-group editorial proxies.',
    pdf_sha256: '92fd0dc8058b6d5c033d72a377912d8cc54e052b612a7f54474ff8d035849fed',
  },
  trend_proxies: [
    {
      concept_id: 'city_streetwear',
      reported_group: 'Streetwear / Casual',
      respondents: 127,
      source_ids: [PAPER, EDITORIAL],
      note: 'Broad-group proxy; 127/209 is not a measured rate for Modern Streetwear itself.',
    },
    {
      concept_id: 'minimal_casual',
      reported_group: 'Minimalist / Old Money',
      respondents: 98,
      source_ids: [PAPER, EDITORIAL],
      note: 'Broad-group proxy; 98/209 is not a measured rate for Minimalist Casual itself.',
    },
    {
      concept_id: 'retro_vintage',
      reported_group: 'Y2K / Vintage / Retro',
      respondents: 85,
      source_ids: [PAPER, EDITORIAL],
      note: 'Broad-group proxy; 85/209 does not distinguish vintage from Y2K or retro.',
    },
    {
      concept_id: 'retro_street',
      reported_group: 'Y2K / Vintage / Retro',
      respondents: 85,
      source_ids: [PAPER, EDITORIAL],
      note: 'Same broad-group proxy; no independent measurement for Retro Street is asserted.',
    },
  ],
};

const concepts = new Map(CONCEPT_CATALOG_DATA.concepts.map((concept) => [concept.id, concept]));
const placeTags = new Set(Object.keys(CONCEPT_CATALOG_DATA.place_type_labels_vi));
const DAY_MS = 86_400_000;
function dateNumber(value: string): number | null {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value
    ? date.getTime()
    : null;
}
function validScore(value: number): boolean {
  return Number.isFinite(value) && value >= 0 && value <= 1;
}

/** Validate authored data at import time and before accepting a revised dataset. */
export function validateConceptRankingData(data: ConceptRankingData): void {
  const sourceIds = new Set(data.sources.map((source) => source.id));
  if (sourceIds.size !== data.sources.length) throw new Error('Duplicate ranking source ID');
  for (const source of data.sources)
    if (
      !source.id ||
      !source.title ||
      !source.note ||
      dateNumber(source.reviewed_on) === null ||
      (source.kind === 'editorial_policy'
        ? source.url !== null
        : !source.url?.startsWith('https://'))
    )
      throw new Error(`Invalid ranking source: ${source.id}`);
  const validSources = (ids: readonly string[]) =>
    ids.length > 0 && new Set(ids).size === ids.length && ids.every((id) => sourceIds.has(id));
  if (!validScore(data.baseline_place_priority) || !validSources(data.baseline_source_ids))
    throw new Error('Invalid ranking baseline');
  for (const row of data.tag_priorities) {
    const concept = concepts.get(row.concept_id);
    if (
      !concept ||
      !validScore(row.value) ||
      !row.note ||
      !validSources(row.source_ids) ||
      !row.place_type_tags.length ||
      new Set(row.place_type_tags).size !== row.place_type_tags.length ||
      row.place_type_tags.some(
        (tag) => !placeTags.has(tag) || !concept.matching.place_type_tags.includes(tag),
      )
    )
      throw new Error(`Invalid ranking tag priority: ${row.concept_id}`);
  }
  const destinationKeys = new Set<string>();
  for (const row of data.destination_priorities) {
    const key = JSON.stringify([row.concept_id, row.provider, row.provider_place_id]);
    if (
      !concepts.has(row.concept_id) ||
      !row.provider ||
      !row.provider_place_id ||
      !validScore(row.value) ||
      !row.note ||
      !validSources(row.source_ids) ||
      destinationKeys.has(key)
    )
      throw new Error(`Invalid ranking destination priority: ${row.concept_id}`);
    destinationKeys.add(key);
  }
  const research = data.trend_research;
  const published = dateNumber(research.published_on);
  const validThrough = dateNumber(research.valid_through);
  if (
    published === null ||
    validThrough === null ||
    !Number.isInteger(research.freshness_days) ||
    research.freshness_days <= 0 ||
    validThrough - published !== research.freshness_days * DAY_MS ||
    !Number.isInteger(research.sample_size) ||
    research.sample_size <= 0 ||
    !research.sampling_note ||
    !research.scope_note ||
    !/^[a-f0-9]{64}$/.test(research.pdf_sha256)
  )
    throw new Error('Invalid ranking trend research');
  const trendConcepts = new Set<string>();
  for (const row of data.trend_proxies) {
    if (
      !concepts.has(row.concept_id) ||
      !row.reported_group ||
      !row.note ||
      !validSources(row.source_ids) ||
      !Number.isInteger(row.respondents) ||
      row.respondents < 0 ||
      row.respondents > research.sample_size ||
      trendConcepts.has(row.concept_id)
    )
      throw new Error(`Invalid ranking trend proxy: ${row.concept_id}`);
    trendConcepts.add(row.concept_id);
  }
}
validateConceptRankingData(CONCEPT_RANKING_DATA);

/**
 * Pure, browser-safe resolution from reviewed configuration. Client-supplied
 * scores, location names and weather never participate. The caller owns K and
 * other eligibility gates; a configured P never proves a concept is eligible.
 */
export function resolveConceptRanking(
  conceptId: string,
  visit: ConceptRankingVisit,
  asOf: string,
): ConfiguredConceptRanking | null {
  const date = dateNumber(asOf);
  if (!concepts.has(conceptId) || date === null) return null;
  let place_priority = CONCEPT_RANKING_DATA.baseline_place_priority;
  let priority_basis: ConfiguredConceptRanking['priority_basis'] = 'baseline';
  let priority_source_ids = [...CONCEPT_RANKING_DATA.baseline_source_ids];
  for (const row of CONCEPT_RANKING_DATA.tag_priorities) {
    if (
      row.concept_id === conceptId &&
      row.place_type_tags.some((tag) => visit.place_type_tags.includes(tag)) &&
      row.value > place_priority
    ) {
      place_priority = row.value;
      priority_basis = row.basis;
      priority_source_ids = [...row.source_ids];
    }
  }
  const destination = CONCEPT_RANKING_DATA.destination_priorities.find(
    (row) =>
      row.concept_id === conceptId &&
      row.provider === visit.provider &&
      row.provider_place_id === visit.provider_place_id,
  );
  if (destination) {
    place_priority = destination.value;
    priority_basis = 'destination';
    priority_source_ids = [...destination.source_ids];
  }
  const proxy = CONCEPT_RANKING_DATA.trend_proxies.find((row) => row.concept_id === conceptId);
  const research = CONCEPT_RANKING_DATA.trend_research;
  const published = dateNumber(research.published_on);
  const validThrough = dateNumber(research.valid_through);
  if (published === null || validThrough === null) return null;
  const trend_status: ConfiguredConceptRanking['trend_status'] = !proxy
    ? 'unsupported'
    : date < published
      ? 'not_yet_published'
      : date > validThrough
        ? 'expired'
        : 'supported_group_proxy';
  return {
    place_priority,
    trend_score:
      proxy && trend_status === 'supported_group_proxy'
        ? proxy.respondents / research.sample_size
        : 0,
    priority_basis,
    priority_source_ids,
    trend_status,
    trend_source_ids: proxy ? [...proxy.source_ids] : [],
  };
}
