import { describe, expect, it } from 'vitest';
import { RequestError } from './trip-http';
import {
  priceSourceFailure,
  priceWatchRoute,
  priceWatchWrite,
  projectCapabilities,
} from './price-watch-proxy';

const trip = '11111111-1111-4111-8111-111111111111';
const watch = '22222222-2222-4222-8222-222222222222';

describe('price watch HTTP boundary', () => {
  it('maps API138 DELETE and the existing stop action to the same command', () => {
    expect(priceWatchRoute('POST', `/api/v1/trips/${trip}/price-watches`)).toEqual({
      kind: 'create',
      tripId: trip,
    });
    expect(priceWatchRoute('GET', `/api/v1/trips/${trip}/price-watches`)).toEqual({
      kind: 'list',
      tripId: trip,
    });
    expect(priceWatchRoute('PATCH', `/api/v1/price-watches/${watch}`)).toEqual({
      kind: 'update',
      watchId: watch,
    });
    expect(priceWatchRoute('POST', `/api/v1/price-watches/${watch}/pause`)).toEqual({
      kind: 'pause',
      watchId: watch,
    });
    expect(priceWatchRoute('GET', `/api/v1/price-watches/${watch}/observations`)).toEqual({
      kind: 'observations',
      watchId: watch,
    });
    const stop = { kind: 'stop', watchId: watch };
    expect(priceWatchRoute('DELETE', `/api/v1/price-watches/${watch}`)).toEqual(stop);
    expect(priceWatchRoute('POST', `/api/v1/price-watches/${watch}/stop`)).toEqual(stop);
    expect(priceWatchRoute('DELETE', `/api/v1/price-watches/${watch}/observations`)).toBeNull();
  });

  it('creates the complete protobuf write shape', () => {
    expect(
      priceWatchWrite(
        {
          provider: 'MOCK_FLIGHT',
          origin: 'DAD',
          destination: 'SGN',
          departure_date: '2099-11-01',
          return_date: null,
          journey_type: 'ONE_WAY',
          passengers: { adults: 1 },
          currency: 'VND',
          threshold_price: '2000000',
          departure_at: '2099-11-01T02:00:00Z',
        },
        false,
      ),
    ).toMatchObject({
      journey_type: 1,
      passengers: { adults: 1, children: 0, infants: 0 },
      threshold_price: '2000000',
      departure_at: { seconds: expect.any(String), nanos: 0 },
    });
  });

  it('lets a new watch omit the provider so Automation picks the configured source', () => {
    const result = priceWatchWrite(
      {
        origin: 'SGN',
        destination: 'HAN',
        departure_date: '2099-12-14',
        journey_type: 'ONE_WAY',
        passengers: { adults: 1 },
        currency: 'VND',
        threshold_price: '1500000',
        departure_at: '2099-12-14T02:00:00Z',
      },
      false,
    );
    expect(result).not.toHaveProperty('provider');
    expect(result).toMatchObject({ origin: 'SGN', destination: 'HAN', journey_type: 1 });
    expect(() => priceWatchWrite({ provider: 7 } as never, false)).toThrowError(RequestError);
  });

  it('keeps only the actionable price-source reasons from Automation errors', () => {
    const grpc = (code: string, details: unknown) => ({
      details: JSON.stringify({ code, details }),
    });
    expect(
      priceSourceFailure(grpc('VALIDATION_FAILED', { reason: 'PROVIDER_QUERY_UNSUPPORTED' })),
    ).toEqual({ statusCode: 400, code: 'VALIDATION_FAILED', reason: 'PROVIDER_QUERY_UNSUPPORTED' });
    expect(
      priceSourceFailure(grpc('SERVICE_UNAVAILABLE', { reason: 'PRICE_PROVIDER_NOT_CONFIGURED' })),
    ).toEqual({
      statusCode: 503,
      code: 'SERVICE_UNAVAILABLE',
      reason: 'PRICE_PROVIDER_NOT_CONFIGURED',
    });
    expect(priceSourceFailure(grpc('VALIDATION_FAILED', null))).toBeNull();
    expect(
      priceSourceFailure(grpc('SERVICE_UNAVAILABLE', { reason: 'SOMETHING_ELSE' })),
    ).toBeNull();
    expect(priceSourceFailure(new Error('boom'))).toBeNull();
  });

  it('encodes nullable patch fields as explicit oneof changes', () => {
    expect(
      priceWatchWrite({ expected_version: 4, return_date: null, cabin_class: 'business' }, true),
    ).toEqual({
      return_date: { clear: true },
      cabin_class: { value: 'business' },
      expected_version: 4,
    });
  });

  it('rejects unknown fields and empty patches', () => {
    expect(() => priceWatchWrite({ expected_version: 1, secret: 'x' }, true)).toThrowError(
      RequestError,
    );
    expect(() => priceWatchWrite({ expected_version: 1 }, true)).toThrowError(RequestError);
  });
});

describe('price watch capabilities', () => {
  it('routes only GET /price-watches/capabilities before the watch-id routes', () => {
    expect(priceWatchRoute('GET', '/api/v1/price-watches/capabilities')).toEqual({
      kind: 'capabilities',
    });
    expect(priceWatchRoute('POST', '/api/v1/price-watches/capabilities')).toBeNull();
    expect(() => priceWatchRoute('GET', '/api/v1/price-watches/capability')).toThrowError(
      RequestError,
    );
  });

  it('projects proto3 output, where zero, false and empty values are omitted', () => {
    expect(
      projectCapabilities({
        provider: 'SEARCHAPI_GOOGLE_FLIGHTS',
        available: true,
        journey_types: ['JOURNEY_TYPE_ONE_WAY'],
        cabin_classes: ['ECONOMY'],
        adults: { min: 1, max: 1 },
        children: {},
        max_passengers: 1,
        currencies: ['VND'],
      }),
    ).toEqual({
      provider: 'SEARCHAPI_GOOGLE_FLIGHTS',
      available: true,
      unavailable_reason: null,
      journey_types: ['ONE_WAY'],
      cabin_classes: ['ECONOMY'],
      passengers: {
        adults: { min: 1, max: 1 },
        children: { min: 0, max: 0 },
        infants: { min: 0, max: 0 },
        max_total: 1,
      },
      currencies: ['VND'],
    });
    expect(
      projectCapabilities({
        provider: 'TRAVELPAYOUTS_CACHE',
        unavailable_reason: 'PRICE_PROVIDER_NOT_CONFIGURED',
        journey_types: [1, 2],
        adults: { min: 1, max: 9 },
      }),
    ).toMatchObject({
      available: false,
      unavailable_reason: 'PRICE_PROVIDER_NOT_CONFIGURED',
      journey_types: ['ONE_WAY', 'ROUND_TRIP'],
    });
  });

  it('rejects malformed Automation output instead of passing it to clients', () => {
    expect(() => projectCapabilities({ provider: 'X', adults: { min: 0, max: 1 } })).toThrow();
    expect(() => projectCapabilities({ provider: 'X', adults: { min: 2, max: 1 } })).toThrow();
    expect(() =>
      projectCapabilities({ provider: 'X', adults: { min: 1, max: 1 }, journey_types: [7] }),
    ).toThrow();
  });
});
