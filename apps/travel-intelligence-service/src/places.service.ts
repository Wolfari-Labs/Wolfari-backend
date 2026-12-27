import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DatabaseProvider } from '@wolfari/database';
import {
  DEFAULT_PLACE_SEARCH_CATEGORIES,
  PLACE_SEARCH_CATEGORIES,
  POI_SEARCH_CATEGORIES,
  poiCategoryGroup,
  poiCategoryLabel,
  isVnProvinceCode,
  signPlaceSelection,
  vnProvinceName,
  type PlaceSearchCategory,
  type PlaceSnapshot,
} from '@wolfari/common';
import { createHash } from 'node:crypto';
import { TravelV1 } from '@wolfari/contracts/grpc';
import {
  DEFAULT_BBOX_LIMIT,
  DEFAULT_LIMIT,
  EMPTY_RESULT,
  MAX_BBOX_DEGREES,
  MAX_EXCLUDED,
  MAX_LIMIT,
  StaleCursorError,
  VIEWPORT_LIMIT,
  catalogReader,
  catalogSnapshot,
  duplicatesCatalog,
  readCatalogPlace,
  searchCatalog,
  THIN_ANSWER,
  type CatalogQuery,
  type CatalogPoi,
  type CatalogResult,
} from './poi-catalog';
import {
  DEFAULT_HIGHLIGHTS,
  MAX_HIGHLIGHTS,
  readHighlights,
  type HighlightQuery,
} from './poi-catalog-highlights';
import { entityHeroImages, heroImages } from './poi-media';
import { allowedDailyCalls } from './provider-settings';
import { dssSearchRegions, scopeExternalPlaces } from './dss-search';
import { loadConfiguredDssBoundary } from './dss-catalog-boundary';

/** Public search group → Geoapify categories ('' = the group is never sent to Geoapify). */
export const PLACE_CATEGORIES: Record<PlaceSearchCategory, string> = {
  tourism: 'tourism',
  restaurant: 'catering.restaurant',
  cafe: 'catering.cafe',
  accommodation: 'accommodation',
  nightlife: 'catering.bar,catering.pub',
  shopping: 'commercial',
  entertainment: 'entertainment,sport',
  wellness: 'service.beauty',
  transport: 'airport,public_transport',
  services: 'service.financial.atm,healthcare.pharmacy,healthcare.hospital',
  other: '',
};
const attribution = 'Powered by Geoapify | © OpenStreetMap contributors';
/** wolfari_key: "dn-…" (golden), "ov-…" (Overture). */
const catalogKey = /^[A-Za-z0-9][\w.:-]{0,119}$/;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
type Cached = { payload: PlaceSnapshot[]; fetched_at: Date; expires_at: Date; status: string };
type ExternalResult = { rows: PlaceSnapshot[]; fetched: Date; stale: boolean; warning?: string };
type PendingLookup = { result: Promise<ExternalResult>; abort: AbortController; waiters: number };

/**
 * Groups searched when the client sends no `category`. Kept at tourism (the pre-POI-OVERTURE
 * behaviour) until the web ships the 4-group UI; then switch to DEFAULT_PLACE_SEARCH_CATEGORIES.
 */
export const UNSET_CATEGORY_GROUPS: readonly PlaceSearchCategory[] = Object.freeze(['tourism']);
/** `category`: '' = UNSET_CATEGORY_GROUPS, 'all' = every group, otherwise one public group. */
export function placeSearchGroups(category: string): PlaceSearchCategory[] | null {
  if (!category) return [...UNSET_CATEGORY_GROUPS];
  if (category === 'all') return [...PLACE_SEARCH_CATEGORIES];
  return (PLACE_SEARCH_CATEGORIES as readonly string[]).includes(category)
    ? [category as PlaceSearchCategory]
    : null;
}
/** Map frame validation shared with the gateway: finite, ordered, at most 2° per side. */
export function bboxProblem(
  b: Partial<TravelV1.BoundingBox>,
): 'INVALID_BBOX' | 'BBOX_TOO_LARGE' | null {
  const values = [b.min_longitude, b.min_latitude, b.max_longitude, b.max_latitude];
  if (values.some((v) => typeof v !== 'number' || !Number.isFinite(v))) return 'INVALID_BBOX';
  const [minLon, minLat, maxLon, maxLat] = values as number[];
  if (minLon! < -180 || maxLon! > 180 || minLat! < -90 || maxLat! > 90) return 'INVALID_BBOX';
  if (minLon! >= maxLon! || minLat! >= maxLat!) return 'INVALID_BBOX';
  if (maxLon! - minLon! > MAX_BBOX_DEGREES || maxLat! - minLat! > MAX_BBOX_DEGREES)
    return 'BBOX_TOO_LARGE';
  return null;
}
export function normalizePlaceSearch(request: TravelV1.SearchPlacesRequest) {
  const query = request.query?.normalize('NFKC').trim() ?? '';
  const scope = request.scope;
  if (
    (scope !== undefined && scope !== 'viewport' && scope !== 'nationwide') ||
    (scope === 'viewport' && !request.bbox) ||
    (scope === 'nationwide' && (request.bbox || !query)) ||
    (scope && (request.geocode || (request.query !== undefined && [...query].length < 2)))
  ) throw new Error('VALIDATION_FAILED');
  // A name narrows the search through the text index, so only browsing needs a small frame.
  const frameProblem = request.bbox ? bboxProblem(request.bbox) : null;
  if (frameProblem && !(frameProblem === 'BBOX_TOO_LARGE' && scope === 'viewport' && query))
    throw new Error('VALIDATION_FAILED');
  const bbox = request.bbox
    ? ([
        request.bbox.min_longitude,
        request.bbox.min_latitude,
        request.bbox.max_longitude,
        request.bbox.max_latitude,
      ] as [number, number, number, number])
    : undefined;
  // Without a position the search is nationwide. Never supply a city as a bias.
  const centre = !scope && !bbox ? request.coordinates : undefined;
  const lat = centre?.latitude, lon = centre?.longitude;
  const exclude = [...new Set(request.exclude_ids ?? [])];
  const radius = request.radius_m ?? 5000;
  const category = request.category ?? '';
  const groups = placeSearchGroups(category);
  const limit = request.limit ?? (scope === 'viewport' ? VIEWPORT_LIMIT : undefined);
  if (
    !uuid.test(request.actor_user_id ?? '') ||
    !uuid.test(request.trip_id ?? '') ||
    query.length > 200 ||
    (centre
      ? !Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat!) > 90 || Math.abs(lon!) > 180
      : !query && !bbox) ||
    !Number.isInteger(radius) ||
    radius < 100 ||
    radius > 20000 ||
    !groups ||
    (limit !== undefined && (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT)) ||
    (scope === 'viewport' && limit! > VIEWPORT_LIMIT) ||
    (request.geocode && query.length < 2) ||
    (request.geocode && (bbox || request.cursor !== undefined)) ||
    (request.cursor !== undefined && !/^[\w-]{1,64}$/.test(request.cursor)) ||
    exclude.length > MAX_EXCLUDED ||
    exclude.some((key) => !catalogKey.test(key))
  )
    throw new Error('VALIDATION_FAILED');
  const geoapify = [
    ...new Set(groups.flatMap((g) => PLACE_CATEGORIES[g].split(',')).filter(Boolean)),
  ];
  return {
    scope: scope as CatalogQuery['scope'],
    query: bbox && !scope ? '' : query,
    ...(centre ? { latitude: Number(lat!.toFixed(4)), longitude: Number(lon!.toFixed(4)) } : {}),
    radius,
    category,
    groups,
    codes: groups.flatMap((g) => POI_SEARCH_CATEGORIES[g]),
    // Nobody chose a group, so a name may be a cafe or a restaurant as well as a sight.
    ...(!category && query && !request.geocode
      ? { otherCodes: DEFAULT_PLACE_SEARCH_CATEGORIES.flatMap((g) => POI_SEARCH_CATEGORIES[g]) }
      : {}),
    geoapify: geoapify.join(','),
    limit,
    bbox,
    geocode: request.geocode === true,
    dssRegions: dssSearchRegions(request.dss_region_codes),
    ...(exclude.length ? { exclude } : {}),
    ...(request.cursor !== undefined ? { cursor: request.cursor } : {}),
  };
}
const calendarDate = (text: string | undefined) => {
  const time = /^\d{4}-\d{2}-\d{2}$/.test(text ?? '') ? Date.parse(`${text}T00:00:00Z`) : NaN;
  // Date.parse accepts 31 February and moves it to March.
  return Number.isNaN(time) || new Date(time).toISOString().slice(0, 10) !== text ? null : new Date(time);
};
/** Months from one date to the other, both included. */
function tripMonths(from: Date, to: Date): number[] {
  const first = from.getUTCFullYear() * 12 + from.getUTCMonth();
  const last = to.getUTCFullYear() * 12 + to.getUTCMonth();
  return Array.from({ length: Math.min(last - first + 1, 12) }, (_, i) => ((first + i) % 12) + 1);
}
export function normalizeHighlights(request: TravelV1.GetPlaceHighlightsRequest): HighlightQuery {
  const limit = request.limit ?? DEFAULT_HIGHLIGHTS;
  const group = request.category ? placeSearchGroups(request.category) : undefined;
  const exclude = [...new Set(request.exclude_ids ?? [])];
  const dated = Boolean(request.from_date || request.to_date);
  const from = calendarDate(request.from_date), to = calendarDate(request.to_date);
  if (
    (dated && (!from || !to || from > to)) ||
    !uuid.test(request.actor_user_id ?? '') ||
    !uuid.test(request.trip_id ?? '') ||
    !isVnProvinceCode(request.province_code) ||
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > MAX_HIGHLIGHTS ||
    (group !== undefined && group?.length !== 1) ||
    exclude.length > MAX_EXCLUDED ||
    exclude.some((key) => !catalogKey.test(key))
  )
    throw new Error('VALIDATION_FAILED');
  return {
    province: request.province_code!,
    limit,
    ...(group ? { group: group[0]! } : {}),
    ...(exclude.length ? { exclude } : {}),
    ...(from && to ? { months: tripMonths(from, to) } : {}),
  };
}
export function geoapifyPlaces(payload: unknown, fetchedAt: string): PlaceSnapshot[] {
  if (!payload || typeof payload !== 'object') throw new Error('PROVIDER_RESPONSE_INVALID');
  const source = payload as {
    features?: { properties?: Record<string, unknown> }[];
    results?: Record<string, unknown>[];
  };
  const records = source.features?.map((x) => x.properties) ?? source.results;
  if (!Array.isArray(records)) throw new Error('PROVIDER_RESPONSE_INVALID');
  return records.slice(0, 20).flatMap((p) => {
    if (
      !p ||
      typeof p.place_id !== 'string' ||
      !p.place_id ||
      p.place_id.length > 2048 ||
      typeof p.lat !== 'number' ||
      typeof p.lon !== 'number' ||
      !Number.isFinite(p.lat) ||
      !Number.isFinite(p.lon) ||
      Math.abs(p.lat) > 90 ||
      Math.abs(p.lon) > 180
    )
      return [];
    const name =
      typeof p.name === 'string'
        ? p.name
        : typeof p.address_line1 === 'string'
          ? p.address_line1
          : p.formatted;
    if (typeof name !== 'string' || !name.trim()) return [];
    return [
      {
        provider: 'GEOAPIFY' as const,
        provider_place_id: p.place_id,
        name: name.slice(0, 255),
        address: typeof p.formatted === 'string' ? p.formatted.slice(0, 1000) : '',
        latitude: p.lat,
        longitude: p.lon,
        categories: Array.isArray(p.categories)
          ? p.categories.filter((c): c is string => typeof c === 'string').slice(0, 20)
          : [],
        fetched_at: fetchedAt,
        attribution,
      },
    ];
  });
}
/** Response-level credits for the sources actually used (catalogue rows carry their own too). */
export function sourceAttribution(
  overture: boolean,
  geoapify: boolean,
): TravelV1.ProviderAttribution[] {
  return [
    ...(overture ? [{ text: 'Overture Maps Foundation', url: 'https://overturemaps.org/' }] : []),
    ...(geoapify ? [{ text: 'Geoapify', url: 'https://www.geoapify.com/' }] : []),
    { text: '© OpenStreetMap contributors', url: 'https://www.openstreetmap.org/copyright' },
  ];
}

type Sign = (place: PlaceSnapshot) => string;
function signer(request: { actor_user_id?: string; trip_id?: string }, secret: string): Sign {
  return (place) =>
    signPlaceSelection(
      { actor: request.actor_user_id!, trip: request.trip_id!, expires: Date.now() + 86400000, place },
      secret,
    );
}
const timestamp = (date: Date) => ({ seconds: String(Math.floor(date.getTime() / 1000)), nanos: 0 });
function catalogPlace(poi: CatalogPoi, sign: Sign, hero?: TravelV1.PlaceImage): TravelV1.Place {
  const place = catalogSnapshot(poi);
  const golden = !poi.source_dataset || poi.source_dataset === 'golden';
  return {
    id: poi.wolfari_key,
    name: place.name,
    address: place.address,
    coordinates: { latitude: place.latitude, longitude: place.longitude },
    opening_hours: [],
    planning_facts_json: JSON.stringify(place.planning_facts),
    categories: place.categories,
    attribution: place.attribution,
    selection_token: sign(place),
    provider: 'WOLFARI',
    category: poi.category,
    category_label: poiCategoryLabel(poi.category),
    tier: poi.tier,
    coord_verified: poi.coord_verified,
    ...(poi.typical_duration_min ? { typical_duration_min: poi.typical_duration_min } : {}),
    activity_type: poi.activity_type ?? '',
    dress_code_hint: poi.dress_code_hint ?? '',
    source_dataset: golden ? 'golden' : poi.source_dataset!,
    category_group: poiCategoryGroup(poi.category) ?? '',
    province_code: poi.province_code ?? '',
    province_name: vnProvinceName(poi.province_code),
    ...(poi.source_dataset === 'overture' && poi.confidence !== null ? { confidence: poi.confidence } : {}),
    data_release: poi.source_release ?? '',
    fetched_at: place.fetched_at ? timestamp(new Date(place.fetched_at)) : undefined,
    ...(hero ? { hero_image: hero } : {}),
    ...(poi.entity_id ? { entity_id: poi.entity_id, merged_count: poi.merged_count ?? 1 } : {}),
    ...(poi.curation_role ? { curation_role: poi.curation_role } : {}),
  };
}
/** Search metadata that only the catalogue knows. */
function catalogMeta(found: CatalogResult) {
  return {
    ...(found.next_cursor ? { next_cursor: found.next_cursor } : {}),
    ...(found.release ? { curation_release: found.release } : {}),
    ...(found.area
      ? {
          search_area: {
            kind: found.area.kind,
            ...(found.area.latitude !== undefined && found.area.longitude !== undefined
              ? { center: { latitude: found.area.latitude, longitude: found.area.longitude } }
              : {}),
            ...(found.area.radius_m !== undefined ? { radius_m: found.area.radius_m } : {}),
            widened: found.area.widened,
          },
        }
      : {}),
    suggestions: found.suggestions.map((item) => ({
      reason: item.reason,
      category_group: item.category_group ?? '',
      province_code: item.province_code ?? '',
      province_name: vnProvinceName(item.province_code),
      name: item.name ?? '',
      count: item.count,
    })),
  };
}

@Injectable()
export class PlacesService {
  private pending = new Map<string, PendingLookup>();
  private readonly logger = new Logger(PlacesService.name);
  constructor(
    private readonly database: DatabaseProvider,
    private readonly config: ConfigService,
  ) {}
  async search(
    request: TravelV1.SearchPlacesRequest,
    signal?: AbortSignal,
  ): Promise<TravelV1.SearchPlacesResponse> {
    signal?.throwIfAborted();
    const query = normalizePlaceSearch(request);
    const limit = query.limit ?? (query.bbox ? DEFAULT_BBOX_LIMIT : DEFAULT_LIMIT);
    const catalogOnly = Boolean(query.bbox || query.scope);
    // Wolfari catalogue first (not for address geocoding); Geoapify only when it falls short.
    const found: CatalogResult = query.geocode
      ? EMPTY_RESULT
      : await this.catalog(query, signal);
    signal?.throwIfAborted();
    const catalog = found.rows;
    // Geoapify needs a centre for places, and only tops up the first page of a thin answer.
    const wantsExternal =
      query.geocode ||
      (!catalogOnly && query.latitude !== undefined && query.cursor === undefined && query.geoapify !== '' &&
        found.matches < (query.query ? THIN_ANSWER : 1));
    const external = wantsExternal ? await this.external(query, signal) : null;
    signal?.throwIfAborted();
    const secret = this.config.get<string>('PLACE_SELECTION_SECRET') ?? '';
    if (secret.length < 32)
      return {
        data: [],
        meta: {
          status: TravelV1.ProviderStatus.PROVIDER_STATUS_ERROR,
          provider: catalogOnly ? 'WOLFARI' : 'GEOAPIFY',
          ...(query.scope ? { scope: query.scope } : {}),
          stale: false,
          is_mock: false,
          warnings: ['PROVIDER_NOT_CONFIGURED'],
          attribution: [],
          snapshot_id: '',
          data_release: '',
          bbox_truncated: false,
        },
      };
    const sign = signer(request, secret);
    const { heroes, warning: photoWarning } = await this.photos(found, signal);
    const curated = catalog.map((poi) => catalogPlace(poi, sign, heroes.get(poi.poi_id)));
    const needsBoundary = !!external?.rows.length && !!query.dssRegions;
    const boundary = needsBoundary
      ? await loadConfiguredDssBoundary(this.config.get<string>('DSS_BOUNDARY_DIR')).catch(() => null)
      : null;
    signal?.throwIfAborted();
    const externalRows = scopeExternalPlaces(
      external?.rows ?? [],
      query.dssRegions,
      boundary?.byPoint.bind(boundary),
    );
    const extra: TravelV1.Place[] = externalRows
      .filter((place) => !duplicatesCatalog(place, [...catalog, ...found.saved]))
      .slice(0, Math.max(limit - curated.length, 0))
      .map((place) => ({
        id: place.provider_place_id,
        name: place.name,
        address: place.address,
        coordinates: { latitude: place.latitude, longitude: place.longitude },
        opening_hours: [],
        categories: place.categories,
        attribution,
        selection_token: sign(place),
        provider: 'GEOAPIFY',
        category: '',
        category_label: '',
        tier: 9,
        coord_verified: false,
        activity_type: '',
        dress_code_hint: '',
        source_dataset: 'geoapify',
        ...(place.planning_facts ? { planning_facts_json: JSON.stringify(place.planning_facts) } : {}),
        category_group: query.groups.length === 1 ? query.groups[0]! : '',
        province_code: place.planning_facts?.region.value?.code ?? '',
        province_name: vnProvinceName(place.planning_facts?.region.value?.code ?? null),
        data_release: '',
        fetched_at: place.fetched_at ? timestamp(new Date(place.fetched_at)) : undefined,
      }));
    const data = [...curated, ...extra];
    const warnings = [
      ...(external?.warning ? [external.warning] : []),
      ...(needsBoundary && !boundary ? ['DSS_BOUNDARY_UNAVAILABLE'] : []),
      ...(!query.geocode && !found.snapshot && (catalogOnly || !external?.rows.length && !external?.warning)
        ? ['POI_CATALOG_UNAVAILABLE'] : []),
      ...(photoWarning ? ['POI_IMAGES_UNAVAILABLE'] : []),
    ];
    const fetched =
      extra.length || !curated.length
        ? (external?.fetched ?? new Date())
        : new Date(catalog[0]!.snapshot_at);
    return {
      data,
      meta: {
        status: data.length
          ? TravelV1.ProviderStatus.PROVIDER_STATUS_SUCCESS
          : warnings.length
            ? TravelV1.ProviderStatus.PROVIDER_STATUS_ERROR
            : TravelV1.ProviderStatus.PROVIDER_STATUS_NO_RESULT,
        provider:
          curated.length && extra.length
            ? 'WOLFARI+GEOAPIFY'
            : curated.length || !external
              ? 'WOLFARI'
              : 'GEOAPIFY',
        fetched_at: timestamp(fetched),
        stale: extra.length > 0 && external?.stale === true,
        is_mock: false,
        warnings,
        ...(query.scope ? { scope: query.scope } : {}),
        attribution: sourceAttribution(
          curated.some((place) => place.source_dataset === 'overture'),
          extra.length > 0,
        ),
        snapshot_id: found.snapshot?.version ?? '',
        data_release: found.snapshot?.release ?? '',
        bbox_truncated: found.truncated,
        ...catalogMeta(found),
      },
    };
  }
  /** Fresh card and selection token for one catalogue place; null when the active snapshot lacks it. */
  async place(request: TravelV1.GetPlaceRequest, signal?: AbortSignal): Promise<TravelV1.GetPlaceResponse | null> {
    const key = request.place_id ?? '';
    if (!uuid.test(request.actor_user_id ?? '') || !uuid.test(request.trip_id ?? '') || !catalogKey.test(key))
      throw new Error('VALIDATION_FAILED');
    const secret = this.config.get<string>('PLACE_SELECTION_SECRET') ?? '';
    if (secret.length < 32) throw new Error('PROVIDER_NOT_CONFIGURED');
    const { snapshot, release, poi } = await readCatalogPlace(catalogReader(this.database, signal), key, signal);
    if (!snapshot) throw new Error('POI_CATALOG_UNAVAILABLE');
    if (!poi) return null;
    const found = { ...EMPTY_RESULT, snapshot, release, rows: [poi] };
    const { heroes, warning } = await this.photos(found, signal);
    return {
      data: catalogPlace(poi, signer(request, secret), heroes.get(poi.poi_id)),
      meta: {
        status: TravelV1.ProviderStatus.PROVIDER_STATUS_SUCCESS,
        provider: 'WOLFARI',
        fetched_at: timestamp(new Date(snapshot.created_at)),
        stale: false,
        is_mock: false,
        warnings: warning ? ['POI_IMAGES_UNAVAILABLE'] : [],
        attribution: sourceAttribution(poi.source_dataset === 'overture', false),
        snapshot_id: snapshot.version,
        data_release: snapshot.release ?? '',
        bbox_truncated: false,
        ...(release ? { curation_release: release } : {}),
      },
    };
  }
  /** The places of a province that a visitor should not miss, with their photo and selection token. */
  async highlights(
    request: TravelV1.GetPlaceHighlightsRequest, signal?: AbortSignal,
  ): Promise<TravelV1.GetPlaceHighlightsResponse> {
    const query = normalizeHighlights(request);
    const secret = this.config.get<string>('PLACE_SELECTION_SECRET') ?? '';
    if (secret.length < 32) throw new Error('PROVIDER_NOT_CONFIGURED');
    const found = await readHighlights(catalogReader(this.database, signal), query, signal);
    if (!found.snapshot) throw new Error('POI_CATALOG_UNAVAILABLE');
    const { heroes, warning } = await this.photos(found, signal);
    const sign = signer(request, secret);
    return {
      data: found.rows.map((poi) => {
        const { priority, area, tip, duration_min } = found.profiles.get(poi.wolfari_key)!;
        return {
          place: { ...catalogPlace(poi, sign, heroes.get(poi.poi_id)), typical_duration_min: duration_min },
          area: area ?? '',
          priority,
          tip: tip ?? '',
        };
      }),
      meta: {
        status: found.rows.length
          ? TravelV1.ProviderStatus.PROVIDER_STATUS_SUCCESS
          : TravelV1.ProviderStatus.PROVIDER_STATUS_NO_RESULT,
        provider: 'WOLFARI',
        fetched_at: timestamp(new Date(found.snapshot.created_at)),
        stale: false,
        is_mock: false,
        warnings: warning ? ['POI_IMAGES_UNAVAILABLE'] : [],
        attribution: sourceAttribution(found.rows.some((poi) => poi.source_dataset === 'overture'), false),
        snapshot_id: found.snapshot.version,
        data_release: found.snapshot.release ?? '',
        bbox_truncated: false,
        ...(found.release ? { curation_release: found.release } : {}),
      },
    };
  }
  /**
   * POI-IMAGES: photos are optional; a storage or batch problem never fails the search. A merged
   * card without its own photo borrows the best one of the records it stands for.
   */
  private async photos(found: CatalogResult, signal?: AbortSignal) {
    const heroes = new Map<string, TravelV1.PlaceImage>();
    let warning = false;
    try {
      const db = catalogReader(this.database, signal);
      for (const [id, hero] of await heroImages(db, found.rows.map((poi) => poi.poi_id))) heroes.set(id, hero);
      const bare = found.rows.filter((poi) => !heroes.has(poi.poi_id) && poi.entity_id && (poi.merged_count ?? 1) > 1);
      if (bare.length && found.release && found.snapshot) {
        const shared = await entityHeroImages(db, found.snapshot.id, found.release, bare.map((poi) => poi.entity_id!));
        for (const poi of bare) if (shared.has(poi.entity_id!)) heroes.set(poi.poi_id, shared.get(poi.entity_id!)!);
      }
    } catch (error) {
      signal?.throwIfAborted();
      warning = true;
      this.logger.warn(`POI photos unavailable: ${error instanceof Error ? error.message : 'error'}`);
    }
    signal?.throwIfAborted();
    return { heroes, warning };
  }
  /** Catalogue failure (e.g. migrations missing) degrades to the Geoapify-only behaviour. */
  private async catalog(
    query: ReturnType<typeof normalizePlaceSearch>,
    signal?: AbortSignal,
  ): Promise<CatalogResult> {
    try {
      return await searchCatalog(catalogReader(this.database, signal), query, signal);
    } catch (error) {
      signal?.throwIfAborted();
      if (error instanceof StaleCursorError || (error instanceof Error && error.message === 'VALIDATION_FAILED')) throw error;
      this.logger.warn(
        `POI_CATALOG_UNAVAILABLE ${error instanceof Error ? error.message.slice(0, 120) : ''}`,
      );
      return EMPTY_RESULT;
    }
  }
  private async external(query: ReturnType<typeof normalizePlaceSearch>, signal?: AbortSignal) {
    signal?.throwIfAborted();
    // Saved places filter the catalogue only; they must not split the provider cache.
    const shared = { ...query, exclude: undefined, cursor: undefined };
    const key = createHash('sha256').update(JSON.stringify(shared)).digest('hex');
    let pending = this.pending.get(key);
    if (!pending) {
      const abort = new AbortController();
      pending = { result: this.load(key, query, abort.signal), abort, waiters: 0 };
      this.pending.set(key, pending);
    }
    const job = pending;
    job.waiters++;
    let cancel: (() => void) | undefined;
    try {
      if (!signal) return await job.result;
      return await new Promise<ExternalResult>((resolve, reject) => {
        cancel = () => reject(signal.reason);
        signal.addEventListener('abort', cancel, { once: true });
        job.result.then(resolve, reject);
        if (signal.aborted) cancel();
      });
    } finally {
      if (cancel) signal?.removeEventListener('abort', cancel);
      if (--job.waiters === 0) {
        if (this.pending.get(key) === job) this.pending.delete(key);
        if (signal?.aborted) job.abort.abort();
      }
    }
  }
  private async load(key: string, query: ReturnType<typeof normalizePlaceSearch>, signal: AbortSignal) {
    const cached = (
      await catalogReader(this.database, signal).query<Cached>(
        "SELECT payload,fetched_at,expires_at,status FROM provider_cache WHERE provider='GEOAPIFY' AND data_type='PLACES' AND canonical_key=$1",
        [key],
      )
    ).rows[0];
    signal.throwIfAborted();
    if (cached && cached.expires_at > new Date())
      return { rows: cached.payload, fetched: cached.fetched_at, stale: false };
    try {
      const apiKey = this.config.get<string>('GEOAPIFY_API_KEY');
      if (!apiKey || (this.config.get<string>('PLACE_SELECTION_SECRET')?.length ?? 0) < 32)
        throw new Error('PROVIDER_NOT_CONFIGURED');
      const limit = await allowedDailyCalls(this.database, 'GEOAPIFY');
      // Atomic persistent daily + 2/s limiter. A restart does not reset the quota.
      const permit = await this.database
        .query(`INSERT INTO provider_usage(provider,usage_day,calls,last_call_at)
        VALUES('GEOAPIFY',(now() AT TIME ZONE 'UTC')::date,1,clock_timestamp()) ON CONFLICT(provider) DO UPDATE
        SET calls=CASE WHEN provider_usage.usage_day=EXCLUDED.usage_day THEN provider_usage.calls+1 ELSE 1 END,
        usage_day=EXCLUDED.usage_day,last_call_at=EXCLUDED.last_call_at
        WHERE (provider_usage.usage_day<>EXCLUDED.usage_day OR provider_usage.calls<$1)
          AND provider_usage.last_call_at<=clock_timestamp()-interval '500 milliseconds' RETURNING calls`, [limit]);
      signal.throwIfAborted();
      if (!permit.rowCount) throw new Error('PROVIDER_RATE_LIMITED');
      const url = new URL(
        query.geocode
          ? 'https://api.geoapify.com/v1/geocode/search'
          : 'https://api.geoapify.com/v2/places',
      );
      url.searchParams.set('apiKey', apiKey);
      url.searchParams.set('limit', '20');
      url.searchParams.set('lang', 'vi');
      if (query.geocode) {
        url.searchParams.set('text', query.query);
        url.searchParams.set('format', 'json');
        if (query.latitude !== undefined)
          url.searchParams.set('bias', `proximity:${query.longitude},${query.latitude}`);
        else url.searchParams.set('filter', 'countrycode:vn');
      } else {
        url.searchParams.set('categories', query.geoapify);
        url.searchParams.set(
          'filter',
          `circle:${query.longitude},${query.latitude},${query.radius}`,
        );
        if (query.query) url.searchParams.set('name', query.query);
      }
      const response = await fetch(url, {
        signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]),
        redirect: 'error',
      });
      if (!response.ok)
        throw new Error(
          response.status === 429
            ? 'PROVIDER_RATE_LIMITED'
            : [401, 403].includes(response.status)
              ? 'PROVIDER_AUTH_FAILED'
              : 'PROVIDER_UNAVAILABLE',
        );
      const fetched = new Date();
      const rows = geoapifyPlaces(await response.json(), fetched.toISOString());
      signal.throwIfAborted();
      await this.database.query(
        `INSERT INTO provider_cache(provider,data_type,canonical_key,payload,status,fetched_at,expires_at)
        VALUES('GEOAPIFY','PLACES',$1,$2::jsonb,$3,$4,$5) ON CONFLICT(provider,data_type,canonical_key) DO UPDATE
        SET payload=EXCLUDED.payload,status=EXCLUDED.status,error_code=NULL,fetched_at=EXCLUDED.fetched_at,expires_at=EXCLUDED.expires_at,updated_at=now()`,
        [
          key,
          JSON.stringify(rows),
          rows.length ? 'SUCCESS' : 'NO_RESULT',
          fetched,
          new Date(fetched.getTime() + (rows.length ? 86400000 : 300000)),
        ],
      );
      return { rows, fetched, stale: false };
    } catch (error) {
      signal.throwIfAborted();
      const code =
        error instanceof Error && /^PROVIDER_[A-Z_]+$/.test(error.message)
          ? error.message
          : 'PROVIDER_UNAVAILABLE';
      const usable = cached && cached.fetched_at.getTime() > Date.now() - 7 * 86400000;
      return {
        rows: usable ? cached.payload : [],
        fetched: usable ? cached.fetched_at : new Date(),
        stale: Boolean(usable),
        warning: code,
      };
    }
  }
}
