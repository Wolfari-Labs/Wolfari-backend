import { readFileSync } from 'node:fs';
import { loadSync, type MethodDefinition, type ServiceDefinition } from '@grpc/proto-loader';
import { GRPC_LOADER_OPTIONS, PROTO_PATHS } from './grpc';
import { afterEach, it, expect, vi } from 'vitest';
import { PlacesProxy, publicHighlight, publicPlace } from '../../../apps/api-gateway/src/places-proxy';
import type { IncomingMessage, ServerResponse } from 'node:http';
const spec = JSON.parse(readFileSync('docs/api/places.openapi.json', 'utf8'));
afterEach(() => vi.unstubAllEnvs());
it('round-trips the opt-in scopes through the Travel wire contract without changing legacy replies', () => {
  const get = spec.paths['/api/v1/trips/{tripId}/places/search'].get;
  const parameter = get.parameters.find((p: { name: string }) => p.name === 'scope');
  expect(parameter.required).toBe(false);
  expect(parameter.schema.enum).toEqual(['viewport', 'nationwide']);
  const meta = spec.components.schemas.SearchResponse.properties.meta;
  expect(meta.properties.scope.enum).toEqual(parameter.schema.enum);
  expect(meta.required).not.toContain('scope');
  const service = loadSync(PROTO_PATHS.travel, GRPC_LOADER_OPTIONS)['wolfari.travel.v1.TravelService'] as ServiceDefinition;
  const rpc = service.SearchPlaces as MethodDefinition<Record<string, unknown>, { meta?: { scope?: string } }>;
  for (const scope of [undefined, 'viewport', 'nationwide']) {
    const request = rpc.requestDeserialize(rpc.requestSerialize({ query: 'huế', scope }));
    const response = rpc.responseDeserialize(rpc.responseSerialize({ meta: { scope } }));
    expect(request.scope).toBe(scope);
    expect(response.meta?.scope).toBe(scope);
  }
});
it('the documented Places routes reach real router auth; no network call', async () => {
  vi.stubEnv('NODE_ENV', 'test');
  vi.stubEnv('GATEWAY_TRIP_SECRET', 's'.repeat(64));
  vi.stubEnv('TRIP_GRPC_TARGET', '127.0.0.1:3202');
  const proxy = new PlacesProxy(async () => {
    throw Error('Must not call upstream without auth');
  });
  let count = 0;
  try {
    for (const [path, methods] of Object.entries(spec.paths))
      for (const method of Object.keys(methods as object)) {
        const request = {
          url: path.replace(/\{[^}]+\}/g, '10000000-0000-4000-8000-000000000001'),
          method: method.toUpperCase(),
          headers: {},
        } as IncomingMessage;
        const output: { statusCode?: number; body?: string } = {};
        const response = Object.assign(output, {
          setHeader() {},
          end(body: string) {
            output.body = body;
          },
        }) as unknown as ServerResponse;
        expect(proxy.matches(request)).toBe(true);
        await proxy.handle(request, response);
        expect(output.statusCode).toBe(401);
        count++;
      }
  } finally {
    proxy.close();
  }
  expect(count).toBe(3);
});
it('a highlight round-trips the Travel wire contract and has every documented field', () => {
  const service = loadSync(PROTO_PATHS.travel, GRPC_LOADER_OPTIONS)['wolfari.travel.v1.TravelService'] as ServiceDefinition;
  const rpc = service.GetPlaceHighlights as MethodDefinition<Record<string, unknown>, { data?: unknown[] }>;
  const request = { province_code: '48', limit: 12, exclude_ids: ['dn-cho-han'], from_date: '2027-01-02', to_date: '2027-01-04' };
  expect(rpc.requestDeserialize(rpc.requestSerialize(request))).toMatchObject(request);
  const place = { id: 'dn-my-khe', name: 'Bãi biển Mỹ Khê', provider: 'WOLFARI', coordinates: { latitude: 16.06, longitude: 108.24 }, selection_token: 't', attribution: 'x' };
  const wire = rpc.responseDeserialize(rpc.responseSerialize({ data: [{ place, priority: 5, area: 'Biển Mỹ Khê' }] }));
  const highlight = publicHighlight(wire.data![0]);
  const [card, profile] = spec.components.schemas.PlaceHighlight.allOf;
  expect(card).toEqual({ $ref: '#/components/schemas/Place' });
  for (const name of [...spec.components.schemas.Place.required, ...profile.required]) expect(highlight, name).toHaveProperty(name);
  expect(highlight).toMatchObject({ priority: 5, area: 'Biển Mỹ Khê', tip: null });
});
it('MAP-POI Place: gateway fills documented defaults and strips proto-loader virtual keys', () => {
  const schema = spec.components.schemas.Place;
  const documented = Object.keys(schema.properties);
  // proto-loader defaults:false omits '', false, 0 and empty arrays (old Travel or Geoapify rows).
  const geoapify = publicPlace({
    id: 'g-1',
    name: 'Cafe',
    coordinates: { latitude: 16, longitude: 108 },
    selection_token: 't',
    attribution: 'Powered by Geoapify | © OpenStreetMap contributors',
  });
  const wolfari = publicPlace({
    id: 'dn-cho-han',
    name: 'Chợ Hàn',
    coordinates: { latitude: 16.068352, longitude: 108.224283 },
    categories: ['market'],
    selection_token: 't',
    attribution: '© OpenStreetMap contributors',
    provider: 'WOLFARI',
    category: 'market',
    category_label: 'Chợ',
    tier: 1,
    typical_duration_min: 60,
    _typical_duration_min: 'typical_duration_min',
    activity_type: 'SHOPPING',
    entity_id: 'e-1',
    merged_count: 2,
    curation_role: 'DESTINATION',
  });
  for (const place of [geoapify, wolfari]) {
    for (const key of schema.required) expect(place).toHaveProperty(key);
    for (const key of Object.keys(place)) expect(documented).toContain(key);
  }
  expect(geoapify).toMatchObject({ provider: 'GEOAPIFY', tier: 9, coord_verified: false });
  expect(geoapify).not.toHaveProperty('typical_duration_min');
  expect(wolfari).toMatchObject({ provider: 'WOLFARI', tier: 1, typical_duration_min: 60 });
  expect(schema.properties.provider.enum).toEqual(['WOLFARI', 'GEOAPIFY']);
  expect(spec.components.schemas.SearchResponse.properties.meta.properties.provider.enum).toEqual([
    'WOLFARI',
    'GEOAPIFY',
    'WOLFARI+GEOAPIFY',
  ]);
});
