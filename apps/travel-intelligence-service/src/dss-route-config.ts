import type { CachedTable, Profile, RouteCache, RouteMode, RoutePolicy } from './dss-route';
import { DssRouteAdapter } from './dss-route';

type Config = { get<T>(name: string): T | undefined };
type CacheRow = { payload: CachedTable };
type Database = { query(sql: string, values: unknown[]): Promise<{ rows: CacheRow[] }> };
const modes = ['DRIVING', 'WALKING', 'CYCLING'] as const;
const urls = { DRIVING: 'OSRM_URL', WALKING: 'OSRM_WALKING_URL', CYCLING: 'OSRM_CYCLING_URL' };

// A deployment pins the actual extracted profile and graph served at each URL.
// osrm-routed ignores the profile name in a request path; aliases must not be relabelled.
export function dssRouteProfiles(config: Config) {
  const profiles: Partial<Record<RouteMode, Profile>> = {};
  const used = new Set<string>();
  const builds = new Set<string>();
  for (const mode of modes) {
    const base = config.get<string>(urls[mode])?.trim();
    const graphRevision = config.get<string>('OSRM_' + mode + '_GRAPH_REVISION')?.trim();
    const profileRevision = config.get<string>('OSRM_' + mode + '_PROFILE_REVISION')?.trim();
    if (!base || !graphRevision || !profileRevision) continue;
    const url = new URL(base);
    if (
      !['http:', 'https:'].includes(url.protocol) ||
      url.search ||
      url.username ||
      url.password ||
      url.hash ||
      ['router.project-osrm.org', 'routing.openstreetmap.de'].includes(url.hostname)
    ) {
      throw Error('Invalid DSS self-host OSRM URL');
    }
    url.pathname = url.pathname.replace(/\/+$/, '') + '/';
    if (used.has(url.href) || builds.has(graphRevision))
      throw Error('DSS modes require distinct OSRM graph builds');
    used.add(url.href);
    builds.add(graphRevision);
    profiles[mode] = { url: url.href, graphRevision, profileRevision };
  }
  return profiles;
}

export class PostgresRouteCache implements RouteCache {
  constructor(private readonly database: Database) {}
  async get(key: string) {
    const result = await this.database.query(
      "SELECT payload FROM provider_cache WHERE provider='OSRM' AND data_type='DSS_TABLE_V1' AND canonical_key=$1 AND status='SUCCESS'",
      [key],
    );
    return result.rows[0]?.payload;
  }
  async put(key: string, value: CachedTable, expiresAt: number) {
    await this.database.query(
      `INSERT INTO provider_cache(provider,data_type,canonical_key,payload,status,fetched_at,expires_at)
      VALUES ('OSRM','DSS_TABLE_V1',$1,$2::jsonb,'SUCCESS',$3,$4)
      ON CONFLICT(provider,data_type,canonical_key) DO UPDATE SET payload=EXCLUDED.payload,status=EXCLUDED.status,
      fetched_at=EXCLUDED.fetched_at,expires_at=EXCLUDED.expires_at,updated_at=now(),error_code=NULL
      WHERE provider_cache.fetched_at <= EXCLUDED.fetched_at`,
      [key, JSON.stringify(value), new Date(value.fetchedAt), new Date(expiresAt)],
    );
  }
}

export function createDssRouteAdapter(config: Config, database: Database, policy: RoutePolicy) {
  return new DssRouteAdapter(dssRouteProfiles(config), policy, new PostgresRouteCache(database), {
    fetch,
    isMock: config.get<string>('DSS_ROUTE_FIXTURE') === 'true',
  });
}
