import { describe, expect, it } from 'vitest';
import { RequestError } from './trip-http';
import { priceSourceFailure, priceWatchRoute, priceWatchWrite, projectCapabilities } from './price-watch-proxy';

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

  it('passes the client timezone through and rejects a non-string one', () => {
    const patch = { expected_version: 2, departure_timezone: 'Asia/Ho_Chi_Minh' };
    expect(priceWatchWrite(patch, true)).toEqual(patch);
    expect(() => priceWatchWrite({ ...patch, departure_timezone: 7 }, true)).toThrowError(
      RequestError,
    );
  });

  it('rejects unknown fields and empty patches', () => {
    expect(() => priceWatchWrite({ expected_version: 1, secret: 'x' }, true)).toThrowError(
      RequestError,
    );
    expect(() => priceWatchWrite({ expected_version: 1 }, true)).toThrowError(RequestError);
  });
});

describe('price watch capabilities route', () => {
  it('is a read-only GET without a Trip', () => {
    expect(priceWatchRoute('GET', '/api/v1/price-watch-capabilities')).toEqual({ kind: 'capabilities' });
    expect(priceWatchRoute('POST', '/api/v1/price-watch-capabilities')).toBeNull();
  });

  it('projects what the fare source compares and keeps omitted zero counts at 0', () => {
    expect(
      projectCapabilities({
        provider: 'SEARCHAPI_GOOGLE_FLIGHTS',
        available: true,
        journey_types: ['ONE_WAY'],
        cabin_classes: ['ECONOMY'],
        max_adults: 1,
        max_passengers: 1,
        currencies: ['VND'],
      }),
    ).toEqual({
      provider: 'SEARCHAPI_GOOGLE_FLIGHTS',
      available: true,
      journey_types: ['ONE_WAY'],
      cabin_classes: ['ECONOMY'],
      max_adults: 1,
      max_children: 0,
      max_infants: 0,
      max_passengers: 1,
      currencies: ['VND'],
      airports: [],
    });
    const airport = {
      code: 'VCS',
      name: 'Côn Đảo',
      city: 'Côn Đảo',
      timezone: 'Asia/Ho_Chi_Minh',
    };
    expect(projectCapabilities({ provider: 'MOCK_FLIGHT', airports: [airport] }).airports).toEqual([
      { ...airport, aliases: [] },
    ]);
    expect(projectCapabilities({ provider: 'MOCK_FLIGHT' }).available).toBe(false);
    expect(() => projectCapabilities({ provider: 'X', journey_types: ['MULTI_CITY'] })).toThrow();
    expect(() => projectCapabilities({ provider: 'X', cabin_classes: 'ECONOMY' })).toThrow();
  });
});
