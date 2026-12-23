import { providerSetting, type ProviderRule } from '@wolfari/common';
import type { DatabaseProvider } from '@wolfari/database';

/**
 * The outside services an operator can switch off. The daily maximum stays below each free tier,
 * so an operator can only lower it. DSS uses its own OSRM client and is not covered.
 */
export const TRAVEL_PROVIDERS = {
  OPEN_METEO: { provider: 'OPEN_METEO', module: 'WEATHER', maxDailyLimit: 9000 },
  GEOAPIFY: { provider: 'GEOAPIFY', module: 'PLACES', maxDailyLimit: 1000 },
  OSRM: { provider: 'OSRM', module: 'ROUTE', maxDailyLimit: null },
} as const satisfies Record<string, ProviderRule>;

/** Call this right before a request leaves; the caller then falls back to its cached answer. */
export async function allowedDailyCalls(
  db: Pick<DatabaseProvider, 'query'>,
  name: keyof typeof TRAVEL_PROVIDERS,
): Promise<number | null> {
  const { enabled, dailyLimit } = await providerSetting(db, TRAVEL_PROVIDERS[name]);
  if (!enabled) throw new Error('PROVIDER_DISABLED');
  return dailyLimit;
}
