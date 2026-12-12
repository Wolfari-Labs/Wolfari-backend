import { describe, expect, it, vi } from 'vitest';
import type { DatabaseProvider } from '@wolfari/database';
import type { WeatherService } from '../weather.service';
import { SEED_COLORS, SEED_CONTEXT_EVIDENCE, SEED_SOURCES, SEED_WEATHER_EVIDENCE } from './palette';
import { BASE_MODEL } from './ranking';
import { DresscodeRankingService } from './dresscode-ranking.service';

const now = new Date('2026-12-10T03:00:00Z');
const activity = {
  id: 'activity',
  category: 'beach',
  activity_type: 'SIGHTSEEING',
  plan_date: '2026-12-11',
  starts_at: '2026-12-11T01:00:00Z',
  ends_at: '2026-12-11T03:00:00Z',
  environment: 'OUTDOOR',
  provider: 'WOLFARI',
  provider_place_id: 'dn-poi',
  latitude: 16.06,
  longitude: 108.24,
  weather: { tag: 'INVENTED', source: 'CLIENT' },
};
function fixture(indoor: boolean) {
  const query = vi.fn(async (sql: string) => {
    if (sql.includes('FROM pois p'))
      return { rows: [{ wolfari_key: 'dn-poi', category: 'museum', indoor }] };
    if (sql.includes('dresscode_scoring_models')) return { rows: [BASE_MODEL] };
    if (sql.includes('dresscode_colors')) return { rows: SEED_COLORS };
    if (sql.includes('dresscode_sources')) return { rows: SEED_SOURCES };
    if (sql.includes('dresscode_context_evidence')) return { rows: SEED_CONTEXT_EVIDENCE };
    if (sql.includes('dresscode_weather_evidence')) return { rows: SEED_WEATHER_EVIDENCE };
    return { rows: [] };
  });
  const database = {
    query,
    withTransaction: async (run: (client: { query: typeof query }) => Promise<unknown>) =>
      run({ query }),
  } as unknown as DatabaseProvider;
  const lookup = vi.fn(async () => ({
    days: new Map([
      [
        '2026-12-11',
        {
          date: '2026-12-11',
          temperature_max_c: 33,
          temperature_min_c: 24,
          uv_index: 8,
          rain_probability: 0,
        },
      ],
    ]),
    fetched_at: now,
    stale: false,
    is_mock: false,
    provider: 'OPEN_METEO',
  }));
  return {
    service: new DresscodeRankingService(database, { lookup } as unknown as WeatherService),
    lookup,
  };
}

describe('additive style context from the existing Travel ranking RPC', () => {
  it('returns canonical POI facts and a server forecast instead of supplied client claims', async () => {
    const f = fixture(false);
    const result = await f.service.rank({ scope_type: 'TRIP', activities: [activity] }, now);
    expect(result.outfit_context).toEqual([
      {
        activity_id: 'activity',
        category: 'museum',
        category_source: 'POI',
        environment: 'OUTDOOR',
        weather: {
          tag: 'HOT_SUNNY',
          source: 'OPEN_METEO',
          fetched_at: now.toISOString(),
          forecast_date: '2026-12-11',
          stale: false,
          is_mock: false,
        },
      },
    ]);
    expect(result.ranking.length).toBeGreaterThan(0);
  });

  it('returns explicit missing weather for indoor POIs without calling the forecast provider', async () => {
    const f = fixture(true);
    const result = await f.service.rank({ scope_type: 'TRIP', activities: [activity] }, now);
    expect(f.lookup).not.toHaveBeenCalled();
    expect(result.outfit_context).toEqual([
      {
        activity_id: 'activity',
        category: 'museum',
        category_source: 'POI',
        environment: 'INDOOR',
        weather: null,
      },
    ]);
  });
});
