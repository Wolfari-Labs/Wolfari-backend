import { describe, expect, it, vi } from 'vitest';
import type { DatabaseProvider } from '@wolfari/database';
import type { WeatherService } from '../weather.service';
import { SEED_COLORS, SEED_CONTEXT_EVIDENCE, SEED_SOURCES, SEED_WEATHER_EVIDENCE } from './palette';
import { BASE_MODEL } from './ranking';
import { DresscodeRankingService } from './dresscode-ranking.service';

const now = new Date('2026-12-07T03:00:00Z');
const act = {
  id: 'activity',
  category: 'other',
  activity_type: 'VISIT',
  plan_date: '2026-12-08',
  starts_at: '2026-12-08T01:00:00Z',
  ends_at: '2026-12-08T02:00:00Z',
  environment: 'UNKNOWN',
  provider: 'WOLFARI',
  provider_place_id: 'dn-museum',
  latitude: 16.06,
  longitude: 108.24,
};
function setup(indoor: boolean | null = true) {
  const query = vi.fn(async (sql: string) => {
    if (sql.includes('FROM pois p'))
      return { rows: [{ wolfari_key: 'dn-museum', category: 'museum', indoor }] };
    if (sql.includes('dresscode_scoring_models')) return { rows: [BASE_MODEL] };
    if (sql.includes('dresscode_colors')) return { rows: SEED_COLORS };
    if (sql.includes('dresscode_sources')) return { rows: SEED_SOURCES };
    if (sql.includes('dresscode_context_evidence')) return { rows: SEED_CONTEXT_EVIDENCE };
    if (sql.includes('dresscode_weather_evidence')) return { rows: SEED_WEATHER_EVIDENCE };
    return { rows: [] };
  });
  const database = {
    query,
    withTransaction: vi.fn(async (work: (client: { query: typeof query }) => Promise<unknown>) =>
      work({ query }),
    ),
  } as unknown as DatabaseProvider;
  const lookup = vi.fn(async () => ({
    days: new Map([
      [
        '2026-12-08',
        {
          date: '2026-12-08',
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
  const weather = { lookup } as unknown as WeatherService;
  return { service: new DresscodeRankingService(database, weather), query, lookup };
}
describe('DresscodeRankingService', () => {
  it('grounds category/environment from the POI catalogue and ignores supplied client weather', async () => {
    const f = setup(true);
    const result = await f.service.rank(
      {
        scope_type: 'ACTIVITY',
        target_id: 'activity',
        activities: [{ ...act, weather: { invented: 'hot' } }],
      },
      now,
    );
    expect(f.lookup).not.toHaveBeenCalled();
    expect(result.primary_color?.id).toBe('black');
    expect(result.per_activity_breakdown[0]).toMatchObject({
      category: 'museum',
      weather_used: false,
    });
  });
  it('fetches one server forecast per rounded point and scores only its grounded tag', async () => {
    const f = setup(false);
    const result = await f.service.rank(
      {
        scope_type: 'SESSION',
        target_id: null,
        plan_date: null,
        activities: [act, { ...act, id: 'second' }],
      },
      now,
    );
    expect(f.lookup).toHaveBeenCalledTimes(1);
    expect(f.lookup).toHaveBeenCalledWith({ latitude: 16.06, longitude: 108.24 }, now);
    expect(result.per_activity_breakdown.every((b) => b.weather_used)).toBe(true);
    expect(result.per_activity_breakdown[0]!.weather_provenance?.tag).toBe('HOT_SUNNY');
  });
  it('does not fabricate weather outside the forecast window or without a point', async () => {
    const f = setup(false);
    const result = await f.service.rank(
      {
        scope_type: 'DAY',
        activities: [{ ...act, plan_date: '2027-01-10' }],
      },
      now,
    );
    expect(f.lookup).not.toHaveBeenCalled();
    expect(result.missing_data).toContain('WEATHER:activity');
  });
  it('falls back to category ranking when the weather provider throws', async () => {
    const f = setup(false);
    f.lookup.mockRejectedValue(new Error('upstream timeout'));
    const result = await f.service.rank(
      {
        scope_type: 'ACTIVITY',
        target_id: 'activity',
        activities: [act],
      },
      now,
    );
    expect(result.status).toBe('READY');
    expect(result.warnings).toContain('WEATHER_PROVIDER_UNAVAILABLE');
    expect(result.per_activity_breakdown[0]!.weather_used).toBe(false);
  });
});
