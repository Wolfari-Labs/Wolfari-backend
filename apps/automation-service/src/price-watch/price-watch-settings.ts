/** One switch for whichever flight price source is configured. */
export const FLIGHT_PRICE_RULE = {
  provider: 'FLIGHT_PRICE',
  module: 'PRICE',
  maxDailyLimit: null,
} as const;

type PriceConfig = { get(key: string): string | undefined };

export function configuredFlightProvider(config: PriceConfig): string | undefined {
  const selected = config.get('PRICE_WATCH_PROVIDER')?.trim();
  if (selected) return selected;
  // Production deployments require an explicit provider before the worker can start.
  if (config.get('NODE_ENV') === 'production') return undefined;
  if (config.get('TRAVELPAYOUTS_TOKEN')?.trim()) return 'TRAVELPAYOUTS_CACHE';
  return config.get('SEARCHAPI_API_KEY')?.trim() ? 'SEARCHAPI_GOOGLE_FLIGHTS' : 'MOCK_FLIGHT';
}

export function liveFlightProviderReady(
  config: PriceConfig,
  provider: string | undefined,
): boolean {
  if (provider === 'SEARCHAPI_GOOGLE_FLIGHTS')
    return Boolean(config.get('SEARCHAPI_API_KEY')?.trim());
  return (
    provider === 'TRAVELPAYOUTS_CACHE' &&
    Boolean(config.get('TRAVELPAYOUTS_TOKEN')?.trim()) &&
    config.get('TRAVELPAYOUTS_VND_VERIFIED') === 'true'
  );
}

function enabled(value: string | undefined): boolean {
  if (value === undefined || value === '') return false;
  if (value === 'true') return true;
  if (value === 'false') return false;
  throw new Error('PRICE_WATCH_WORKER_ENABLED must be true or false');
}

function integer(
  name: string,
  value: string | undefined,
  fallback: number,
  minimum: number,
  maximum: number,
): number {
  const raw = value ?? String(fallback);
  if (!/^\d+$/.test(raw)) throw new Error(`${name} must be an integer`);
  const result = Number(raw);
  if (!Number.isSafeInteger(result) || result < minimum || result > maximum)
    throw new Error(`${name} is out of range`);
  return result;
}

export function workerSettings(config: PriceConfig) {
  const workerEnabled = enabled(config.get('PRICE_WATCH_WORKER_ENABLED'));
  const pollMs = integer(
    'PRICE_WATCH_WORKER_POLL_MS',
    config.get('PRICE_WATCH_WORKER_POLL_MS'),
    1000,
    100,
    60_000,
  );
  const leaseMs = integer(
    'PRICE_WATCH_ATTEMPT_LEASE_MS',
    config.get('PRICE_WATCH_ATTEMPT_LEASE_MS'),
    30_000,
    1000,
    300_000,
  );
  const providerTimeoutMs = integer(
    'PRICE_WATCH_PROVIDER_TIMEOUT_MS',
    config.get('PRICE_WATCH_PROVIDER_TIMEOUT_MS'),
    5000,
    50,
    60_000,
  );
  const batchSize = integer(
    'PRICE_WATCH_WORKER_BATCH_SIZE',
    config.get('PRICE_WATCH_WORKER_BATCH_SIZE'),
    20,
    1,
    100,
  );
  if (providerTimeoutMs >= leaseMs)
    throw new Error('PRICE_WATCH_PROVIDER_TIMEOUT_MS must be shorter than the lease');
  if (
    workerEnabled &&
    config.get('NODE_ENV') === 'production' &&
    !liveFlightProviderReady(config, configuredFlightProvider(config))
  )
    throw new Error('MOCK_FLIGHT worker cannot run in production');
  return { workerEnabled, pollMs, leaseMs, providerTimeoutMs, batchSize };
}

// Inspect only the named file. Never merge shell values, echo a key or call the provider.
export function checkPriceWatch(values: Record<string, string>) {
  const config = { get: (key: string) => values[key] };
  const settings = workerSettings(config);
  const provider = configuredFlightProvider(config);
  const production = values.NODE_ENV === 'production';
  const liveReady = liveFlightProviderReady(config, provider);
  const mock = provider === 'MOCK_FLIGHT' && !production;
  if (
    provider &&
    !['MOCK_FLIGHT', 'SEARCHAPI_GOOGLE_FLIGHTS', 'TRAVELPAYOUTS_CACHE'].includes(provider)
  )
    throw new Error('Unsupported PRICE_WATCH_PROVIDER');
  if (production && provider === 'MOCK_FLIGHT')
    throw new Error('MOCK_FLIGHT is for development only');
  if (provider === 'SEARCHAPI_GOOGLE_FLIGHTS' && !liveReady)
    throw new Error('Missing SEARCHAPI_API_KEY');
  if (provider === 'TRAVELPAYOUTS_CACHE' && !liveReady)
    throw new Error('Requires TRAVELPAYOUTS_TOKEN and TRAVELPAYOUTS_VND_VERIFIED=true');
  const status = !settings.workerEnabled ? 'PAUSED' : mock ? 'MOCK' : 'READY';
  return { status, production, provider: provider ?? 'UNCONFIGURED', liveReady, ...settings };
}
