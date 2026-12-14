import { expect, it } from 'vitest';
import { checkPriceWatch } from './price-watch-settings';

const paused = {
  NODE_ENV: 'production',
  PRICE_WATCH_PROVIDER: 'SEARCHAPI_GOOGLE_FLIGHTS',
  SEARCHAPI_API_KEY: 'secret-do-not-print',
  PRICE_WATCH_WORKER_ENABLED: 'false',
};

it('reports a paused provider without leaking secrets or mutating its settings', () => {
  const result = checkPriceWatch(Object.freeze(paused));
  expect(result).toMatchObject({
    status: 'PAUSED',
    liveReady: true,
    providerTimeoutMs: 5000,
    leaseMs: 30000,
  });
  expect(JSON.stringify(result)).not.toContain(paused.SEARCHAPI_API_KEY);
  expect(checkPriceWatch({ ...paused, PRICE_WATCH_WORKER_ENABLED: 'true' }).status).toBe('READY');
});

it('separates development mock, unconfigured production and an active live worker', () => {
  expect(checkPriceWatch({ PRICE_WATCH_WORKER_ENABLED: 'true' }).status).toBe('MOCK');
  expect(checkPriceWatch({ NODE_ENV: 'production' })).toMatchObject({
    status: 'PAUSED',
    provider: 'UNCONFIGURED',
  });
  expect(() =>
    checkPriceWatch({ NODE_ENV: 'production', PRICE_WATCH_WORKER_ENABLED: 'true' }),
  ).toThrow('production');
  expect(() => checkPriceWatch({ PRICE_WATCH_PROVIDER: 'bad-secret' })).toThrow(
    /^Unsupported PRICE_WATCH_PROVIDER$/,
  );
  expect(() => checkPriceWatch({ ...paused, SEARCHAPI_API_KEY: '' })).toThrow('SEARCHAPI_API_KEY');
  expect(() => checkPriceWatch({ TRAVELPAYOUTS_TOKEN: 'key' })).toThrow('VND_VERIFIED');
  expect(() => checkPriceWatch({ ...paused, PRICE_WATCH_ATTEMPT_LEASE_MS: '5000' })).toThrow(
    'shorter',
  );
  expect(() => checkPriceWatch({ ...paused, PRICE_WATCH_WORKER_BATCH_SIZE: '101' })).toThrow(
    'out of range',
  );
});
