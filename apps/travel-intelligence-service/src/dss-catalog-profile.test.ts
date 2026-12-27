import { describe, expect, it } from 'vitest';
import type { PlanningFacts } from '@wolfari/dss-core';
import { pinDssCatalog } from './dss-catalog';
import type { ProfileRow } from './dss-catalog-profile';

const revision = '1'.repeat(40);
/** Like the real polygons, this one ends before the shoreline: no beach pin falls inside it. */
const boundary = { revision, has: (code: string) => ['46', '48'].includes(code), byPoint: () => null };
const unknown = { value: null, origin: 'PROVIDER', status: 'UNKNOWN', evidence: null, stale: null } as const;
const evidence = { source: 'overture', record_id: 'dn-my-khe', revision: null, license: null, attribution: null, fetched_at: null };
const sourced = <T>(value: T, source = 'overture') =>
  ({ value, origin: 'PROVIDER', status: 'SOURCE_SUPPORTED', stale: null, evidence: { ...evidence, source } }) as const;
const pin = (latitude: number, longitude: number) => ({ latitude, longitude, quality: 'PROVIDER_REPORTED' as const, pileup: false });
const OLD = pin(16.0701, 108.2502);
const NEW = { latitude: 16.0612, longitude: 108.246 };

/** What a trip stored on the day the place was saved, before anybody corrected the pin. */
const saved = (over: Partial<PlanningFacts> = {}): PlanningFacts => ({
  version: 'dss-facts-v1', canonical_key: 'dn-my-khe', catalog_revision: 'v1',
  coordinates: sourced(OLD), region: unknown, hours: unknown, duration_minutes: sourced(60), ...over,
});
type Row = ProfileRow & Record<string, unknown>;
const place = (over: Partial<Row> = {}): Row => ({
  wolfari_key: 'dn-my-khe', category: 'beach', planning_facts: null, province_code: '48', latitude: OLD.latitude, longitude: OLD.longitude,
  coord_pileup: false, attribution: '© OpenStreetMap contributors', license: 'ODbL-1.0', explore_status: 'ELIGIBLE', approved_on: '2026-12-27', ...over,
});
const profile: Partial<Row> = {
  priority: 5, area: 'Biển Mỹ Khê', duration_min: 90, preferred: [{ start_minute: 300, end_minute: 450 }], meals: [], indoor: false,
  season: [3, 4, 5], ticket_vnd_min: 0, ticket_vnd_max: 0, tip: 'Ra biển sớm', profile_source: 'hiểu biết chung',
};
const moved: Partial<Row> = { location: { ...NEW, province_code: '48', access: true } };
const teamHours: Partial<Row> = {
  hours: 'Mo-Su 05:00-19:00', hours_source: 'team', hours_reference: 'hiểu biết chung', hours_collected_on: '2026-12-27',
  hours_windows: [{ weekday: 1, start_minute: 300, end_minute: 1140 }],
};
async function resolve(row: Row, facts = saved(), limits: Parameters<typeof pinDssCatalog>[1] = boundary) {
  const db = {
    query: async <T extends Record<string, unknown>>(sql: string) => ({
      rows: (sql.includes('LEFT JOIN') ? [row] : [{ id: 'snapshot' }]) as unknown as T[],
    }),
  };
  return (await (await pinDssCatalog(db, limits)).resolve([{ occurrenceId: 'a', facts }]))[0]!;
}
/** Production-like snapshot: typed facts with a region taken from the polygons. */
const typed = (over: Partial<PlanningFacts> = {}) =>
  saved({ region: { ...sourced({ code: '48', boundary_revision: revision }, 'boundary'), evidence: { ...evidence, source: 'boundary', revision } }, ...over });

describe('region of a catalogue place', () => {
  it('comes from its province code when the snapshot has no typed facts and the pin is past the shoreline', async () => {
    const result = await resolve(place());
    expect(result.resolvedRegion).toEqual({ code: '48', boundary_revision: revision });
    expect(result.regionSource).toBe('CATALOG_IDENTITY');
    expect(result.facts.region.evidence?.source).toBe('wolfari-catalog');
    expect(result.facts.coordinates.value).toEqual(OLD);
  });
  it('comes from its province code when typed facts could not place it', async () => {
    expect((await resolve(place({ planning_facts: typed({ region: unknown }) }))).resolvedRegion?.code).toBe('48');
  });
  it('falls back to the polygon only without a province code', async () => {
    const byPoint = () => ({ code: '46', boundary_revision: revision });
    expect((await resolve(place(), saved(), { ...boundary, byPoint })).resolvedRegion?.code).toBe('48');
    const nowhere = await resolve(place({ province_code: null }), saved(), { ...boundary, byPoint });
    expect([nowhere.resolvedRegion?.code, nowhere.regionSource]).toEqual(['46', 'POLYGON']);
  });
  it('is never borrowed by a pin the user moved or cleared, whatever the release corrected', async () => {
    for (const value of [{ ...pin(16.2, 108.1), quality: 'USER_REPORTED' as const }, null]) {
      const own = saved({ coordinates: { value, origin: 'USER_OVERRIDE', status: 'UNKNOWN', evidence: null, stale: null } });
      for (const row of [place({ ...profile, ...moved }), place({ ...profile, ...moved, planning_facts: typed() })]) {
        const result = await resolve(row, own);
        expect(result.facts.coordinates).toEqual(own.coordinates);
        expect([result.resolvedRegion, result.regionSource]).toEqual([null, 'UNRESOLVED']);
      }
    }
  });
});

describe('pin corrected by the active release', () => {
  it('replaces the pin a trip saved earlier', async () => {
    const result = await resolve(place({ ...profile, ...moved }));
    expect(result.facts.coordinates.value).toEqual({ ...NEW, quality: 'ENTRANCE', pileup: false });
    expect(result.resolvedRegion?.code).toBe('48');
  });
  it('replaces the pin of typed facts and keeps the region', async () => {
    for (const facts of [saved(), typed()]) {
      const result = await resolve(place({ ...profile, ...moved, planning_facts: typed() }), facts);
      expect(result.facts.coordinates.value).toMatchObject(NEW);
      expect(result.resolvedRegion?.code).toBe('48');
    }
  });
  it('also corrects the province saved with a wrong pin', async () => {
    const result = await resolve(place({ location: { ...NEW, province_code: '46' }, planning_facts: typed() }), typed());
    expect(result.resolvedRegion?.code).toBe('46');
    expect(result.facts.coordinates.value?.quality).toBe('PROVIDER_REPORTED');
  });
  it('leaves an ordinary saved region alone', async () =>
    expect((await resolve(place({ planning_facts: typed() }), typed())).regionSource).toBe('SAVED'));
});

describe('planning profile', () => {
  it('is returned in the engine shape with its duration', async () => {
    const result = await resolve(place(profile));
    expect(result.profile).toEqual({
      priority: 5, area: 'Biển Mỹ Khê', preferred: [{ start_minute: 300, end_minute: 450 }], season: [3, 4, 5], meals: [], indoor: false, ticket_vnd: { min: 0, max: 0 }, tip: 'Ra biển sớm',
    });
    expect(result.facts.duration_minutes).toMatchObject({ value: 90, evidence: { source: 'wolfari-team' } });
    expect((await resolve(place())).profile).toBeNull();
  });
  it('never replaces minutes or hours that the user typed', async () => {
    const own = { ...unknown, origin: 'USER_OVERRIDE' as const };
    const result = await resolve(place({ ...profile, ...teamHours }), saved({ duration_minutes: { ...own, value: 30 }, hours: own }));
    expect([result.facts.duration_minutes.value, result.facts.hours]).toEqual([30, own]);
    const legacy = (value: number | null) => saved({ duration_minutes: { ...unknown, origin: 'LEGACY_UNVERIFIED', value } });
    expect((await resolve(place(profile), legacy(25))).facts.duration_minutes.value).toBe(25);
    expect((await resolve(place(profile), legacy(null))).facts.duration_minutes.value).toBe(90);
  });
  it('makes team hours binding, also over hours the provider recorded', async () => {
    const recorded = sourced({ raw: 'x', kind: 'ACCESS' as const, timezone: 'Asia/Ho_Chi_Minh', parser_version: 'p', windows: [], exceptions: [] });
    const { hours } = (await resolve(place({ ...profile, ...teamHours, planning_facts: typed({ hours: recorded }) }))).facts;
    expect(hours).toMatchObject({ value: { raw: 'Mo-Su 05:00-19:00' }, evidence: { source: 'team' } });
    expect(hours.value?.estimated).toBeUndefined();
    const website = await resolve(place({ ...teamHours, hours_source: 'website', planning_facts: typed({ hours: recorded }) }));
    expect(website.facts.hours).toEqual(recorded);
  });
  it('is approved with its release, except for records the release leaves out', async () => {
    const approved = async (over: Partial<Row>) => (await resolve(place(over))).approved;
    expect(await approved({})).toBe(true);
    expect(await approved({ explore_status: null })).toBe(true);
    expect(await approved({ explore_status: 'EXCLUDED' })).toBe(false);
    // A hidden duplicate speaks with the profile of its main record.
    expect(await approved({ ...profile, explore_status: 'EXCLUDED' })).toBe(true);
    expect(await approved({ ...profile, approved_on: null })).toBe(false);
  });
});
