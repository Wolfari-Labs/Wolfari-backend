import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DatabaseProvider } from '@wolfari/database';
import { TravelV1 } from '@wolfari/contracts/grpc';
import { createHash } from 'node:crypto';
import { allowedDailyCalls, TRAVEL_PROVIDERS } from './provider-settings';
import { VIETNAM_BBOX } from './route.service';

/**
 * FR-TI01 weather. Open-Meteo's free API (non-commercial, no key, CC BY 4.0 attribution) gives
 * up to 16 days of daily forecast with rain probability and UV, which the DSS rules need, and the
 * same forecast by the hour for people to read. One call fetches every day for a point; the whole
 * series is cached, so a trip's days share it.
 *
 * Past days (a finished trip's recap) come from Open-Meteo's historical archive instead: observed
 * temperatures and rainfall, one call per point and calendar month. Those answers carry the
 * HISTORICAL_OBSERVATION warning, and their rain_probability is 1 for a day with at least
 * RAINY_DAY_MM of rain and 0 otherwise, because it was observed rather than forecast.
 */
export const WEATHER_TTL_MS = 3 * 3600_000;
export const FORECAST_DAYS = 16;
/** Open-Meteo's free tier allows 10,000 calls a day; stay well under it. */
export const DAILY_CALL_LIMIT = TRAVEL_PROVIDERS.OPEN_METEO.maxDailyLimit;
/** The archive (ERA5 reanalysis) starts in 1940. */
export const ARCHIVE_FIRST_DATE = '1940-01-01';
/** A day counts as rainy from this much precipitation. */
export const RAINY_DAY_MM = 1;
/** The last week of observations can still be filled in or revised; older months never change. */
export const ARCHIVE_RECENT_TTL_MS = 6 * 3600_000;
export const ARCHIVE_SETTLED_TTL_MS = 30 * 86400_000;
const SETTLED_AFTER_DAYS = 7;
export const HISTORICAL_WARNING = 'HISTORICAL_OBSERVATION';
const PROVIDER = 'OPEN_METEO';
const DEFAULT_URL = 'https://api.open-meteo.com/v1/';
const DEFAULT_ARCHIVE_URL = 'https://archive-api.open-meteo.com/v1/';
const ATTRIBUTION = [{ text: 'Weather data by Open-Meteo.com', url: 'https://open-meteo.com/' }];
const DATE = /^\d{4}-\d{2}-\d{2}$/;

export type HourlyWeather = {
  hour: number; // 0..23, Vietnam time
  temperature_c: number;
  rain_probability: number; // 0..1
  weather_code?: number; // WMO code
  is_day?: boolean;
};
export type DailyWeather = {
  date: string;
  temperature_max_c: number;
  temperature_min_c: number;
  rain_probability: number; // 0..1
  uv_index?: number;
  /** Shown to people only: rules and their input hashes read the daily numbers. */
  hours?: HourlyWeather[];
};
type Point = { latitude: number; longitude: number };
type Cached = { payload: DailyWeather[] | null; fetched_at: Date; expires_at: Date };
export type WeatherLookup = {
  days: Map<string, DailyWeather>;
  fetched_at?: Date;
  stale: boolean;
  is_mock: boolean;
  provider: string;
  error?: string;
};

/** Validates a point inside Vietnam and rounds it to ~1 km so nearby stops share a cache row. */
export function normalizePoint(coordinate: unknown): Point {
  const c = coordinate as { latitude?: unknown; longitude?: unknown } | undefined;
  const latitude = c?.latitude,
    longitude = c?.longitude;
  if (
    typeof latitude !== 'number' ||
    typeof longitude !== 'number' ||
    !Number.isFinite(latitude) ||
    !Number.isFinite(longitude) ||
    latitude < VIETNAM_BBOX.minLat ||
    latitude > VIETNAM_BBOX.maxLat ||
    longitude < VIETNAM_BBOX.minLon ||
    longitude > VIETNAM_BBOX.maxLon
  )
    throw new Error('VALIDATION_FAILED');
  return { latitude: Number(latitude.toFixed(2)), longitude: Number(longitude.toFixed(2)) };
}

export function normalizeWeather(request: TravelV1.GetWeatherRequest) {
  const date = request.date;
  if (typeof date !== 'string' || !DATE.test(date) || Number.isNaN(Date.parse(`${date}T00:00:00Z`)))
    throw new Error('VALIDATION_FAILED');
  return { point: normalizePoint(request.coordinate), date };
}

/** Today's date in Vietnam, as YYYY-MM-DD. */
export function vietnamToday(now = new Date()) {
  return new Date(now.getTime() + 7 * 3600_000).toISOString().slice(0, 10);
}

/** True when `date` is inside the provider's forecast window (today .. today + 15). */
export function inForecastRange(date: string, now = new Date()) {
  const today = Date.parse(`${vietnamToday(now)}T00:00:00Z`);
  const day = Date.parse(`${date}T00:00:00Z`);
  return day >= today && day < today + FORECAST_DAYS * 86400000;
}

/** True when `date` is before today in Vietnam. YYYY-MM-DD strings sort like the dates they name. */
export function isPastDate(date: string, now = new Date()) {
  return date < vietnamToday(now);
}

const addDays = (date: string, days: number) =>
  new Date(Date.parse(`${date}T00:00:00Z`) + days * 86400000).toISOString().slice(0, 10);

/**
 * The archive range a past date is fetched with: its whole calendar month, clipped to yesterday.
 * Every day of a trip in that month then shares one call and one cache row.
 */
export function archiveWindow(date: string, now = new Date()) {
  const [year, month] = date.split('-').map(Number);
  const monthEnd = new Date(Date.UTC(year!, month!, 0)).toISOString().slice(0, 10);
  const yesterday = addDays(vietnamToday(now), -1);
  return { start: `${date.slice(0, 7)}-01`, end: monthEnd < yesterday ? monthEnd : yesterday };
}

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
const round1 = (v: number) => Math.round(v * 10) / 10;
const share = (percent: number) => Math.min(1, Math.max(0, percent / 100));

function dailyColumns(payload: unknown) {
  const daily = (payload as { daily?: Record<string, unknown> } | null)?.daily;
  if (!daily || typeof daily !== 'object' || !Array.isArray(daily.time))
    throw new Error('PROVIDER_RESPONSE_INVALID');
  return {
    time: daily.time as unknown[],
    column: (name: string) => (Array.isArray(daily[name]) ? (daily[name] as unknown[]) : []),
  };
}

/**
 * Open-Meteo `hourly` arrays → the hours of each date. Hours without a temperature or a chance of
 * rain are left out, and so is everything when the answer has no hourly part.
 */
function openMeteoHourly(payload: unknown) {
  const days = new Map<string, HourlyWeather[]>();
  const hourly = (payload as { hourly?: Record<string, unknown> } | null)?.hourly;
  if (!hourly || typeof hourly !== 'object' || !Array.isArray(hourly.time)) return days;
  const column = (name: string) => (Array.isArray(hourly[name]) ? (hourly[name] as unknown[]) : []);
  const temperature = column('temperature_2m'),
    rain = column('precipitation_probability'),
    code = column('weather_code'),
    day = column('is_day');
  (hourly.time as unknown[]).forEach((time, i) => {
    const [, date, hour] = /^(\d{4}-\d{2}-\d{2})T([01]\d|2[0-3]):00$/.exec(String(time)) ?? [];
    const degrees = num(temperature.at(i)),
      pop = num(rain.at(i)),
      wmo = num(code.at(i)),
      light = num(day.at(i));
    if (!date || degrees === undefined || pop === undefined) return;
    const hours = days.get(date) ?? [];
    days.set(date, hours);
    hours.push({
      hour: Number(hour),
      temperature_c: round1(degrees),
      rain_probability: share(pop),
      ...(wmo === undefined ? {} : { weather_code: wmo }),
      ...(light === undefined ? {} : { is_day: light === 1 }),
    });
  });
  return days;
}

/** Open-Meteo `daily` arrays → one record per day. Missing values make that day unusable. */
export function openMeteoDaily(payload: unknown): DailyWeather[] {
  const { time, column } = dailyColumns(payload);
  const byHour = openMeteoHourly(payload);
  const max = column('temperature_2m_max'),
    min = column('temperature_2m_min'),
    rain = column('precipitation_probability_max'),
    uv = column('uv_index_max');
  return time.flatMap((date, i) => {
    const hi = num(max.at(i)),
      lo = num(min.at(i)),
      pop = num(rain.at(i));
    if (
      typeof date !== 'string' ||
      !DATE.test(date) ||
      hi === undefined ||
      lo === undefined ||
      pop === undefined
    )
      return [];
    const u = num(uv.at(i));
    const hours = byHour.get(date);
    return [
      {
        date,
        temperature_max_c: round1(hi),
        temperature_min_c: round1(lo),
        rain_probability: share(pop),
        ...(u === undefined ? {} : { uv_index: round1(u) }),
        ...(hours ? { hours } : {}),
      },
    ];
  });
}

/**
 * Open-Meteo archive `daily` arrays → one record per observed day. The archive has no UV and no
 * rain probability: rain_probability records whether it rained (≥ RAINY_DAY_MM). The last few
 * days are still null while the reanalysis catches up, so they are left out.
 */
export function openMeteoArchiveDaily(payload: unknown): DailyWeather[] {
  const { time, column } = dailyColumns(payload);
  const max = column('temperature_2m_max'),
    min = column('temperature_2m_min'),
    rain = column('precipitation_sum');
  return time.flatMap((date, i) => {
    const hi = num(max.at(i)),
      lo = num(min.at(i)),
      mm = num(rain.at(i));
    if (
      typeof date !== 'string' ||
      !DATE.test(date) ||
      hi === undefined ||
      lo === undefined ||
      mm === undefined
    )
      return [];
    return [
      {
        date,
        temperature_max_c: round1(hi),
        temperature_min_c: round1(lo),
        rain_probability: mm >= RAINY_DAY_MM ? 1 : 0,
      },
    ];
  });
}

/** Deterministic test data: same point and date always give the same values. */
export function mockDay(point: Point, date: string): DailyWeather {
  const h = createHash('sha256').update(`${point.latitude},${point.longitude},${date}`).digest();
  const max = 24 + (h[0] % 10),
    min = 16 + (h[1] % 8),
    rain = (h[2] % 101) / 100,
    wettest = 6 + (h[4] % 14);
  return {
    date,
    temperature_max_c: max,
    temperature_min_c: min,
    rain_probability: rain,
    uv_index: 3 + (h[3] % 9),
    // Warmest at 14:00, coolest at 02:00; the chance of rain falls away from its wettest hour.
    hours: Array.from({ length: 24 }, (_, hour) => {
      const warmth = (1 + Math.cos(((hour - 14) / 12) * Math.PI)) / 2;
      const chance = rain * Math.max(0.2, 1 - Math.abs(hour - wettest) / 6);
      return {
        hour,
        temperature_c: round1(min + (max - min) * warmth),
        rain_probability: Math.round(chance * 100) / 100,
        weather_code: chance >= 0.6 ? 63 : chance >= 0.3 ? 3 : 1,
        is_day: hour >= 6 && hour < 18,
      };
    }),
  };
}

const seconds = (d: Date) => ({ seconds: String(Math.floor(d.getTime() / 1000)), nanos: 0 });

@Injectable()
export class WeatherService {
  constructor(
    private readonly database: DatabaseProvider,
    private readonly config: ConfigService,
  ) {}

  private get mock() {
    return this.config.get<string>('TRAVEL_WEATHER_MOCK')?.trim() === 'true';
  }

  private endpoint(setting: string, fallback: string, path: string) {
    const base = this.config.get<string>(setting)?.trim() || fallback;
    return new URL(path, base.endsWith('/') ? base : `${base}/`);
  }

  /** The cached or freshly fetched daily series for one point. Never throws for provider trouble. */
  async lookup(point: Point, now = new Date()): Promise<WeatherLookup> {
    if (this.mock) {
      const days = new Map<string, DailyWeather>();
      for (let i = 0; i < FORECAST_DAYS; i++) {
        const date = addDays(vietnamToday(now), i);
        days.set(date, mockDay(point, date));
      }
      return { days, fetched_at: now, stale: false, is_mock: true, provider: 'MOCK' };
    }
    const url = this.endpoint('OPEN_METEO_URL', DEFAULT_URL, 'forecast');
    url.searchParams.set('latitude', String(point.latitude));
    url.searchParams.set('longitude', String(point.longitude));
    url.searchParams.set(
      'daily',
      'temperature_2m_max,temperature_2m_min,precipitation_probability_max,uv_index_max',
    );
    url.searchParams.set('hourly', 'temperature_2m,precipitation_probability,weather_code,is_day');
    url.searchParams.set('timezone', 'Asia/Ho_Chi_Minh');
    url.searchParams.set('forecast_days', String(FORECAST_DAYS));
    return this.series(
      // v2: days carry their hours.
      { v: 2, points: [point.latitude, point.longitude] },
      url,
      openMeteoDaily,
      WEATHER_TTL_MS,
      now,
    );
  }

  /**
   * Observed weather for the month around a past date. Never throws for provider trouble.
   * Months that ended over a week ago are cached for 30 days; recent ones for 6 hours.
   */
  async history(point: Point, date: string, now = new Date()): Promise<WeatherLookup> {
    if (this.mock) {
      const { rain_probability, temperature_max_c, temperature_min_c } = mockDay(point, date);
      const day = {
        date,
        temperature_max_c,
        temperature_min_c,
        rain_probability: rain_probability >= 0.5 ? 1 : 0,
      };
      return {
        days: new Map([[date, day]]),
        fetched_at: now,
        stale: false,
        is_mock: true,
        provider: 'MOCK',
      };
    }
    const { start, end } = archiveWindow(date, now);
    const url = this.endpoint('OPEN_METEO_ARCHIVE_URL', DEFAULT_ARCHIVE_URL, 'archive');
    url.searchParams.set('latitude', String(point.latitude));
    url.searchParams.set('longitude', String(point.longitude));
    url.searchParams.set('start_date', start);
    url.searchParams.set('end_date', end);
    url.searchParams.set('daily', 'temperature_2m_max,temperature_2m_min,precipitation_sum');
    url.searchParams.set('timezone', 'Asia/Ho_Chi_Minh');
    const settled = end < addDays(vietnamToday(now), -SETTLED_AFTER_DAYS);
    return this.series(
      { v: 1, archive: [point.latitude, point.longitude, start, end] },
      url,
      openMeteoArchiveDaily,
      settled ? ARCHIVE_SETTLED_TTL_MS : ARCHIVE_RECENT_TTL_MS,
      now,
    );
  }

  /**
   * One Open-Meteo daily series behind the shared cache and the shared daily call quota.
   * An expired row is refreshed; when that fails it is still served, labelled stale.
   */
  private async series(
    identity: Record<string, unknown>,
    url: URL,
    parse: (payload: unknown) => DailyWeather[],
    ttlMs: number,
    now: Date,
  ): Promise<WeatherLookup> {
    const key = createHash('sha256').update(JSON.stringify(identity)).digest('hex');
    const cached = (
      await this.database.query<Cached>(
        `SELECT payload,fetched_at,expires_at FROM provider_cache WHERE provider='${PROVIDER}' AND data_type='WEATHER' AND canonical_key=$1`,
        [key],
      )
    ).rows[0];
    const toMap = (rows: DailyWeather[] | null) => new Map((rows ?? []).map((d) => [d.date, d]));
    if (cached && cached.expires_at > now)
      return {
        days: toMap(cached.payload),
        fetched_at: cached.fetched_at,
        stale: false,
        is_mock: false,
        provider: PROVIDER,
      };
    try {
      const limit = await allowedDailyCalls(this.database, 'OPEN_METEO');
      const permit = await this.database.query(
        `INSERT INTO provider_usage(provider,usage_day,calls,last_call_at)
        VALUES('${PROVIDER}',(now() AT TIME ZONE 'UTC')::date,1,clock_timestamp()) ON CONFLICT(provider) DO UPDATE
        SET calls=CASE WHEN provider_usage.usage_day=EXCLUDED.usage_day THEN provider_usage.calls+1 ELSE 1 END,
        usage_day=EXCLUDED.usage_day,last_call_at=EXCLUDED.last_call_at
        WHERE provider_usage.usage_day<>EXCLUDED.usage_day OR provider_usage.calls<$1 RETURNING calls`,
        [limit],
      );
      if (!permit.rowCount) throw new Error('PROVIDER_RATE_LIMITED');
      const response = await fetch(url, { signal: AbortSignal.timeout(4000), redirect: 'error' });
      if (response.status === 429) throw new Error('PROVIDER_RATE_LIMITED');
      if (!response.ok) throw new Error('PROVIDER_UNAVAILABLE');
      const days = parse(await response.json());
      const fetched = new Date();
      await this.database.query(
        `INSERT INTO provider_cache(provider,data_type,canonical_key,payload,status,fetched_at,expires_at)
        VALUES('${PROVIDER}','WEATHER',$1,$2::jsonb,$3,$4,$5) ON CONFLICT(provider,data_type,canonical_key) DO UPDATE
        SET payload=EXCLUDED.payload,status=EXCLUDED.status,error_code=NULL,fetched_at=EXCLUDED.fetched_at,expires_at=EXCLUDED.expires_at,updated_at=now()`,
        [
          key,
          JSON.stringify(days),
          days.length ? 'SUCCESS' : 'NO_RESULT',
          fetched,
          new Date(fetched.getTime() + ttlMs),
        ],
      );
      return {
        days: toMap(days),
        fetched_at: fetched,
        stale: false,
        is_mock: false,
        provider: PROVIDER,
      };
    } catch (error) {
      const code =
        error instanceof Error && /^PROVIDER_[A-Z_]+$/.test(error.message)
          ? error.message
          : 'PROVIDER_UNAVAILABLE';
      // An expired forecast is still better than none; it is labelled stale.
      if (cached?.payload)
        return {
          days: toMap(cached.payload),
          fetched_at: cached.fetched_at,
          stale: true,
          is_mock: false,
          provider: PROVIDER,
          error: code,
        };
      return { days: new Map(), stale: false, is_mock: false, provider: PROVIDER, error: code };
    }
  }

  /** Provider metadata for a lookup, shared by GetWeather and the DSS provider_sources. */
  meta(
    found: WeatherLookup,
    status: TravelV1.ProviderStatus,
    warnings: string[] = [],
  ): TravelV1.ProviderMetadata {
    return {
      status,
      provider: found.provider,
      ...(found.fetched_at ? { fetched_at: seconds(found.fetched_at) } : {}),
      stale: found.stale,
      is_mock: found.is_mock,
      warnings: [...warnings, ...(found.error ? [found.error] : [])],
      attribution: found.is_mock ? [] : ATTRIBUTION,
    };
  }

  async weather(
    request: TravelV1.GetWeatherRequest,
    now = new Date(),
  ): Promise<TravelV1.GetWeatherResponse> {
    const { point, date } = normalizeWeather(request);
    const past = isPastDate(date, now);
    if (past ? date < ARCHIVE_FIRST_DATE : !inForecastRange(date, now))
      return {
        meta: {
          status: TravelV1.ProviderStatus.PROVIDER_STATUS_NO_RESULT,
          provider: this.mock ? 'MOCK' : PROVIDER,
          stale: false,
          is_mock: this.mock,
          warnings: ['FORECAST_OUT_OF_RANGE'],
        },
      };
    const found = past ? await this.history(point, date, now) : await this.lookup(point, now);
    const warnings = past ? [HISTORICAL_WARNING] : [];
    const day = found.days.get(date);
    if (!day)
      return {
        meta: this.meta(
          found,
          found.error && !found.stale
            ? TravelV1.ProviderStatus.PROVIDER_STATUS_ERROR
            : TravelV1.ProviderStatus.PROVIDER_STATUS_NO_RESULT,
          warnings,
        ),
      };
    return {
      data: {
        forecast_at: seconds(new Date(`${date}T00:00:00+07:00`)),
        temperature_c: day.temperature_max_c,
        temperature_min_c: day.temperature_min_c,
        rain_probability: day.rain_probability,
        ...(day.uv_index === undefined ? {} : { uv_index: day.uv_index }),
        ...(day.hours ? { hours: day.hours } : {}),
      },
      meta: this.meta(found, TravelV1.ProviderStatus.PROVIDER_STATUS_SUCCESS, warnings),
    };
  }
}
