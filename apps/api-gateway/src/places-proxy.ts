import { Client, credentials, Metadata, type ServiceError } from '@grpc/grpc-js';
import { loadSync, type ServiceDefinition, type MethodDefinition } from '@grpc/proto-loader';
import { GRPC_CLIENT_OPTIONS, GRPC_LOADER_OPTIONS, PROTO_PATHS } from '@wolfari/contracts/grpc';
import { DSS_SCOPE, isInternalGrpcTarget, isVnProvinceCode, productionTransportBlocked } from '@wolfari/common';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { TripClient } from './trip-client';
import { publicPlaceImage } from './poi-image-http';
import {
  authenticate,
  domainFailure,
  ensureQuery,
  fail,
  grpcFailure,
  json,
  RequestError,
  responseRecord,
  timestampToIso,
  uuid,
  type SessionValidator,
} from './trip-http';
const service = loadSync(PROTO_PATHS.travel, GRPC_LOADER_OPTIONS)[
  'wolfari.travel.v1.TravelService'
] as ServiceDefinition;
const PLACE_PROVIDERS = ['WOLFARI', 'GEOAPIFY'];
const SEARCH_PROVIDERS = ['WOLFARI', 'GEOAPIFY', 'WOLFARI+GEOAPIFY'];
const SOURCE_DATASETS = ['golden', 'overture', 'geoapify', 'osm'];
const CURATION_ROLES = ['DESTINATION', 'SERVICE', 'ACCESS', 'UNKNOWN'];
const SEARCH_AREAS = ['AROUND', 'FRAME', 'NATIONWIDE'];
const SUGGESTION_REASONS = ['OTHER_GROUP', 'OTHER_AREA', 'SIMILAR_NAME'];
/** POI-OVERTURE §4.1 `category` values. Omitting the group keeps the tourism default. */
export const PLACE_SEARCH_GROUPS = [
  'tourism',
  'restaurant',
  'cafe',
  'accommodation',
  'nightlife',
  'shopping',
  'entertainment',
  'wellness',
  'transport',
  'services',
  'other',
  'all',
];
/** 400 with a specific error code (INVALID_BBOX, BBOX_TOO_LARGE). */
export class BboxError extends Error {}
/** Catalogue key of a WOLFARI place ("dn-…", "ov-…"). */
const PLACE_ID = /^[A-Za-z0-9][\w.:-]{0,119}$/;
const MAX_EXCLUDED = 100;
const MAX_HIGHLIGHTS = 30;
/** `exclude=ov-1,dn-2`: catalogue keys the trip already has. */
function excludedIds(url: URL) {
  const ids = url.searchParams.get('exclude')?.split(',') ?? [];
  if (ids.length > MAX_EXCLUDED || ids.some((id) => !PLACE_ID.test(id))) throw new RequestError('Invalid exclude');
  return ids;
}
/** `bbox=minLon,minLat,maxLon,maxLat`, at most 2° per side unless a name narrows the search. */
export function parseBbox(value: string | null, named = false) {
  if (value === null) return undefined;
  const parts = value.split(',');
  const numbers = parts.map((part) =>
    /^-?\d{1,3}(\.\d{1,8})?$/.test(part.trim()) ? Number(part) : NaN,
  );
  if (parts.length !== 4 || numbers.some((n) => !Number.isFinite(n)))
    throw new BboxError('INVALID_BBOX');
  const [minLon, minLat, maxLon, maxLat] = numbers as [number, number, number, number];
  if (
    minLon < -180 ||
    maxLon > 180 ||
    minLat < -90 ||
    maxLat > 90 ||
    minLon >= maxLon ||
    minLat >= maxLat
  )
    throw new BboxError('INVALID_BBOX');
  if (!named && (maxLon - minLon > 2 || maxLat - minLat > 2)) throw new BboxError('BBOX_TOO_LARGE');
  return {
    min_longitude: minLon,
    min_latitude: minLat,
    max_longitude: maxLon,
    max_latitude: maxLat,
  };
}
/**
 * Public Place shape (MAP-POI §4.1). proto-loader runs with defaults:false, so empty/false/0
 * fields and proto3 `optional` virtual oneof keys (`_name`) are normalized here.
 */
export function publicPlace(value: unknown): Record<string, unknown> {
  const row = responseRecord(value);
  const fields = Object.fromEntries(Object.entries(row).filter(([key]) => !key.startsWith('_')));
  const text = (key: string) => (typeof row[key] === 'string' ? row[key] : '');
  const provider = PLACE_PROVIDERS.includes(text('provider')) ? text('provider') : 'GEOAPIFY';
  const duration = row.typical_duration_min;
  delete fields.typical_duration_min;
  delete fields.fetched_at;
  delete fields.confidence;
  delete fields.planning_facts_json;
  if (typeof row.planning_facts_json === 'string' && row.planning_facts_json)
    fields.planning_facts = responseRecord(JSON.parse(row.planning_facts_json));
  delete fields.entity_id;
  delete fields.merged_count;
  delete fields.curation_role;
  const confidence = row.confidence;
  const merged = row.merged_count;
  const dataset = text('source_dataset');
  return {
    ...fields,
    address: text('address'),
    categories: Array.isArray(row.categories) ? row.categories : [],
    provider,
    category: text('category'),
    category_label: text('category_label'),
    tier: typeof row.tier === 'number' && Number.isInteger(row.tier) && row.tier > 0 ? row.tier : 9,
    coord_verified: row.coord_verified === true,
    ...(typeof duration === 'number' && Number.isInteger(duration) && duration > 0
      ? { typical_duration_min: duration }
      : {}),
    activity_type: text('activity_type'),
    dress_code_hint: text('dress_code_hint'),
    // POI-OVERTURE (additive, nullable).
    source_dataset: SOURCE_DATASETS.includes(dataset)
      ? dataset
      : provider === 'WOLFARI'
        ? 'golden'
        : 'geoapify',
    category_group: text('category_group') || null,
    province_code: text('province_code') || null,
    province_name: text('province_name') || null,
    confidence: typeof confidence === 'number' && Number.isFinite(confidence) ? confidence : null,
    data_release: text('data_release') || null,
    fetched_at: row.fetched_at ? timestampToIso(row.fetched_at) : null,
    // POI-IMAGES (additive, nullable): licensed photo with credits.
    hero_image: publicPlaceImage(row.hero_image),
    // POI-CURATION (additive): present only when the active release says something.
    ...(text('entity_id')
      ? {
          entity_id: text('entity_id'),
          merged_count: typeof merged === 'number' && Number.isInteger(merged) && merged > 0 ? merged : 1,
        }
      : {}),
    ...(CURATION_ROLES.includes(text('curation_role')) ? { curation_role: text('curation_role') } : {}),
  };
}
/** Paging, the area really searched and what to try instead; shared by both Places endpoints. */
export function publicSearchMeta(value: object) {
  const meta = responseRecord(value);
  const area = meta.search_area ? responseRecord(meta.search_area) : null;
  const center = area?.center ? responseRecord(area.center) : null;
  const text = (value: unknown) => (typeof value === 'string' && value ? value : null);
  return {
    next_cursor: text(meta.next_cursor),
    search_area:
      area && SEARCH_AREAS.includes(String(area.kind))
        ? {
            kind: area.kind,
            // proto-loader omits a coordinate of exactly 0.
            center: center
              ? { latitude: Number(center.latitude ?? 0), longitude: Number(center.longitude ?? 0) }
              : null,
            radius_m: typeof area.radius_m === 'number' ? area.radius_m : null,
            widened: area.widened === true,
          }
        : null,
    suggestions: (Array.isArray(meta.suggestions) ? meta.suggestions : []).flatMap((value) => {
      const item = responseRecord(value);
      if (!SUGGESTION_REASONS.includes(String(item.reason))) return [];
      return [
        {
          reason: item.reason,
          category_group: text(item.category_group),
          province_code: text(item.province_code),
          province_name: text(item.province_name),
          name: text(item.name),
          count: Number(item.count ?? 0),
        },
      ];
    }),
    curation_release: text(meta.curation_release),
  };
}
/** A search card plus what the planning profile says about the place. */
export function publicHighlight(value: unknown) {
  const row = responseRecord(value);
  const text = (item: unknown) => (typeof item === 'string' && item ? item : null);
  return { ...publicPlace(row.place), area: text(row.area), priority: Number(row.priority), tip: text(row.tip) };
}
function decodePlaceId(value: string): string | null {
  try {
    const id = decodeURIComponent(value);
    return PLACE_ID.test(id) ? id : null;
  } catch {
    return null;
  }
}
export class PlacesProxy {
  private readonly trip: TripClient;
  private travel?: Client;
  constructor(private readonly validate: SessionValidator) {
    const target = process.env.TRIP_GRPC_TARGET ?? '127.0.0.1:3202';
    const secret = process.env.GATEWAY_TRIP_SECRET ?? '';
    if (!isInternalGrpcTarget(target) || secret.length < 32 || productionTransportBlocked())
      throw new Error('Places Trip transport invalid');
    this.trip = new TripClient(target, secret);
  }
  matches(request: IncomingMessage & { originalUrl?: string }) {
    try {
      return /^\/api\/v1\/trips\/[^/]+\/places(\/|$)/.test(
        new URL(request.originalUrl ?? request.url ?? '/', 'http://localhost').pathname,
      );
    } catch {
      return false;
    }
  }
  private search(input: Record<string, unknown>, correlation: string, signal: AbortSignal) {
    return this.travelCall('SearchPlaces', input, correlation, signal);
  }
  private travelCall(
    name: 'SearchPlaces' | 'GetPlace' | 'GetPlaceHighlights',
    input: Record<string, unknown>,
    correlation: string,
    signal: AbortSignal,
  ): Promise<Record<string, unknown>> {
    signal.throwIfAborted();
    const target = process.env.TRAVEL_GRPC_TARGET ?? '127.0.0.1:3203';
    const secret = process.env.GATEWAY_TRAVEL_SECRET ?? '';
    if (!isInternalGrpcTarget(target) || secret.length < 32)
      return Promise.reject(new Error('Travel unavailable'));
    this.travel ??= new Client(target, credentials.createInsecure(), GRPC_CLIENT_OPTIONS);
    const method = service[name] as MethodDefinition<
      Record<string, unknown>,
      Record<string, unknown>
    >;
    const metadata = new Metadata();
    metadata.set('x-caller-service', 'ApiGateway');
    metadata.set('x-service-secret', secret);
    metadata.set('x-correlation-id', correlation);
    return new Promise((resolve, reject) => {
      const cancel = () => call.cancel();
      const call = this.travel!.makeUnaryRequest(
        method.path,
        method.requestSerialize,
        method.responseDeserialize,
        input,
        metadata,
        { deadline: Date.now() + 8000 },
        (error: ServiceError | null, result?: Record<string, unknown>) => {
          signal.removeEventListener('abort', cancel);
          if (error) reject(error);
          else resolve(result!);
        },
      );
      signal.addEventListener('abort', cancel, { once: true });
      if (signal.aborted) cancel();
    });
  }
  async handle(request: IncomingMessage & { originalUrl?: string }, response: ServerResponse) {
    response.setHeader('Cache-Control', 'no-store');
    const controller = new AbortController();
    const { signal } = controller;
    const cancel = () => controller.abort();
    response.once?.('close', cancel);
    try {
      const url = new URL(request.originalUrl ?? request.url ?? '/', 'http://localhost');
      // Saving a picked place goes through PlanItemsProxy (POST selected-locations + selection_token).
      const match = /^\/api\/v1\/trips\/([^/]+)\/places\/([^/]+)$/.exec(url.pathname);
      const list = match?.[2] === 'search' || match?.[2] === 'highlights' ? match[2] : null;
      const placeId = match && !list ? decodePlaceId(match[2]!) : null;
      if (!match || !uuid.test(match[1]!) || request.method !== 'GET' || (!list && !placeId))
        return fail(response, 404, 'RESOURCE_NOT_FOUND');
      const tripId = match[1]!.toLowerCase();
      const auth = await authenticate(request, response, this.validate, false);
      if (!auth || response.destroyed || signal.aborted) return;
      // GetTrip checks the same active membership and non-deleted trip as GetPlan, including
      // archived trips. No need to read every activity, location, outfit and packing item.
      await this.trip.call('GetTrip', { actor_user_id: auth.actorUserId, trip_id: tripId },
        auth.correlationId, signal);
      if (signal.aborted) return;
      if (placeId) {
        ensureQuery(url, []);
        const result = await this.travelCall('GetPlace',
          { actor_user_id: auth.actorUserId, trip_id: tripId, place_id: placeId }, auth.correlationId, signal);
        if (signal.aborted) return;
        const meta = responseRecord(result.meta);
        return json(response, 200, {
          data: publicPlace(result.data),
          meta: {
            warnings: meta.warnings ?? [],
            snapshot_id: typeof meta.snapshot_id === 'string' && meta.snapshot_id ? meta.snapshot_id : null,
          },
        });
      }
      if (list === 'highlights') {
        ensureQuery(url, ['province_code', 'limit', 'category', 'exclude', 'from', 'to']);
        const province = url.searchParams.get('province_code');
        const limitText = url.searchParams.get('limit');
        const category = url.searchParams.get('category');
        const from = url.searchParams.get('from'), to = url.searchParams.get('to');
        const exclude = excludedIds(url);
        if (
          !isVnProvinceCode(province) ||
          (from === null) !== (to === null) ||
          // Travel checks that both are real dates in order.
          [from, to].some((date) => date !== null && !/^\d{4}-\d{2}-\d{2}$/.test(date)) ||
          (limitText !== null && (!/^\d{1,2}$/.test(limitText) || +limitText < 1 || +limitText > MAX_HIGHLIGHTS)) ||
          (category !== null && (category === 'all' || !PLACE_SEARCH_GROUPS.includes(category)))
        ) throw new RequestError('Invalid highlights');
        const result = await this.travelCall('GetPlaceHighlights', {
          actor_user_id: auth.actorUserId, trip_id: tripId, province_code: province,
          ...(limitText !== null ? { limit: Number(limitText) } : {}),
          ...(category !== null ? { category } : {}),
          ...(exclude.length ? { exclude_ids: exclude } : {}),
          ...(from !== null ? { from_date: from, to_date: to } : {}),
        }, auth.correlationId, signal);
        if (signal.aborted) return;
        const meta = responseRecord(result.meta);
        return json(response, 200, {
          data: (Array.isArray(result.data) ? result.data : []).map(publicHighlight),
          meta: {
            warnings: meta.warnings ?? [],
            snapshot_id: typeof meta.snapshot_id === 'string' && meta.snapshot_id ? meta.snapshot_id : null,
            curation_release: publicSearchMeta(meta).curation_release,
          },
        });
      }
      {
        ensureQuery(url, [
          'q',
          'latitude',
          'longitude',
          'radius_m',
          'category',
          'geocode',
          'dss_region_codes',
          'bbox',
          'limit',
          'scope',
          'cursor',
          'exclude',
        ]);
        const regions = url.searchParams.get('dss_region_codes')?.split(',');
        if (regions && (regions.length > DSS_SCOPE.length || new Set(regions).size !== regions.length ||
            regions.some(code => !(DSS_SCOPE as readonly string[]).includes(code))))
          return fail(response, 422, 'UNSUPPORTED_DSS_SCOPE');
        const limitText = url.searchParams.get('limit');
        const scope = url.searchParams.get('scope');
        const query = url.searchParams.get('q');
        const term = query?.normalize('NFKC').trim() ?? '';
        const bbox = parseBbox(url.searchParams.get('bbox'), scope === 'viewport' && Boolean(term));
        const cursor = url.searchParams.get('cursor');
        const exclude = excludedIds(url);
        if (cursor !== null && !/^[\w-]{1,64}$/.test(cursor)) throw new RequestError('Invalid page');
        if (
          (scope !== null && scope !== 'viewport' && scope !== 'nationwide') ||
          (scope === 'viewport' && !bbox) ||
          (scope === 'nationwide' && (bbox || !term)) ||
          (scope && (url.searchParams.get('geocode') === 'true' ||
            (query !== null && ([...term].length < 2 || term.length > 200))))
        ) throw new RequestError('Invalid scoped search');
        const maxLimit = scope === 'viewport' ? 10 : 300;
        if (limitText !== null && (!/^\d{1,3}$/.test(limitText) || +limitText < 1 || +limitText > maxLimit))
          throw new RequestError('Invalid limit');
        const category = url.searchParams.get('category') ?? '';
        if (category && !PLACE_SEARCH_GROUPS.includes(category))
          throw new RequestError('Invalid category');
        const number = (key: string) => {
          const value = url.searchParams.get(key);
          if (value === null) return null;
          const n = value === '' ? NaN : Number(value);
          if (!Number.isFinite(n)) throw new RequestError('Invalid coordinate');
          return n;
        };
        const latitude = number('latitude'), longitude = number('longitude');
        if ((latitude === null) !== (longitude === null)) throw new RequestError('Invalid coordinate');
        // Never invent a position: a name alone is searched nationwide, and nothing at all is an error.
        if (!term && !bbox && latitude === null)
          return fail(response, 400, 'VALIDATION_FAILED', { details: { reason: 'SEARCH_AREA_REQUIRED' } });
        const radius = number('radius_m') ?? 5000;
        if (
          !Number.isInteger(radius) ||
          radius < 100 ||
          radius > 20000 ||
          !['true', 'false'].includes(url.searchParams.get('geocode') ?? 'false')
        )
          throw new RequestError('Invalid search');
        const result = await this.search(
          {
            actor_user_id: auth.actorUserId,
            trip_id: tripId,
            ...(scope ? { scope } : {}),
            ...(query !== null ? { query } : {}),
            ...(!scope && latitude !== null ? { coordinates: { latitude, longitude } } : {}),
            radius_m: radius,
            ...(regions ? { dss_region_codes: regions } : {}),
            category,
            geocode: url.searchParams.get('geocode') === 'true',
            ...(bbox ? { bbox } : {}),
            ...(limitText !== null ? { limit: Number(limitText) } : {}),
            ...(cursor !== null ? { cursor } : {}),
            ...(exclude.length ? { exclude_ids: exclude } : {}),
          },
          auth.correlationId,
          signal,
        );
        if (signal.aborted) return;
        const meta = responseRecord(result.meta);
        if (scope && meta.scope !== scope)
          return fail(response, 503, 'PLACES_SCOPE_UNSUPPORTED', { retryable: false });
        if (![1, 2, 3].includes(Number(meta.status))) throw new Error('Invalid Places status');
        const rows = Array.isArray(result.data) ? result.data : [];
        return json(response, 200, {
          data: rows.map(publicPlace),
          meta: {
            ...(scope ? { scope } : {}),
            provider: SEARCH_PROVIDERS.includes(String(meta.provider)) ? meta.provider : 'GEOAPIFY',
            status: { 1: 'SUCCESS', 2: 'NO_RESULT', 3: 'ERROR' }[Number(meta.status)],
            fetched_at: meta.fetched_at ? timestampToIso(meta.fetched_at) : null,
            stale: meta.stale === true,
            is_mock: false,
            warnings: meta.warnings ?? [],
            snapshot_id:
              typeof meta.snapshot_id === 'string' && meta.snapshot_id ? meta.snapshot_id : null,
            data_release:
              typeof meta.data_release === 'string' && meta.data_release ? meta.data_release : null,
            bbox_truncated: meta.bbox_truncated === true,
            ...publicSearchMeta(meta),
          },
        });
      }
    } catch (error) {
      if (signal.aborted) return;
      if (error instanceof BboxError) return fail(response, 400, error.message);
      if (error instanceof RequestError) return fail(response, 400, 'VALIDATION_FAILED');
      // The list changed under the cursor; the client starts again from the first page.
      if (domainFailure(error)?.details?.reason === 'PLACES_CURSOR_STALE')
        return fail(response, 400, 'VALIDATION_FAILED', { details: { reason: 'PLACES_CURSOR_STALE' } });
      return grpcFailure(response, error, request.method !== 'GET');
    } finally {
      response.removeListener?.('close', cancel);
    }
  }
  close() {
    this.trip.close();
    this.travel?.close();
  }
}
