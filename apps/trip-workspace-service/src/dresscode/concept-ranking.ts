export type ConceptRankingFactors = {
  readonly place_priority: number | null;
  readonly trend_score: number | null;
  readonly weather_fit?: number | null;
};

export const CONCEPT_RANKING_WEIGHTS = Object.freeze({
  place_priority: 0.5,
  trend_score: 0.3,
  weather_fit: 0.2,
});

function validScore(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1;
}

/**
 * Scores configured place preference and trends, with verified weather when available.
 * Null means ranking data is insufficient or invalid; it does not mean the concept
 * failed its separate eligibility conditions. No missing scores are fabricated.
 */
export function calculateConceptRankingScore(factors: ConceptRankingFactors): number | null {
  const { place_priority, trend_score, weather_fit } = factors;
  if (!validScore(place_priority) || !validScore(trend_score)) return null;
  if (weather_fit !== null && weather_fit !== undefined && !validScore(weather_fit)) return null;

  const base =
    CONCEPT_RANKING_WEIGHTS.place_priority * place_priority +
    CONCEPT_RANKING_WEIGHTS.trend_score * trend_score;
  const baseWeight = CONCEPT_RANKING_WEIGHTS.place_priority + CONCEPT_RANKING_WEIGHTS.trend_score;
  return weather_fit === null || weather_fit === undefined
    ? base / baseWeight
    : (base + CONCEPT_RANKING_WEIGHTS.weather_fit * weather_fit) /
        (baseWeight + CONCEPT_RANKING_WEIGHTS.weather_fit);
}
