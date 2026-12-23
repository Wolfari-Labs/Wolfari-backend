import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PlanningFacts } from '@wolfari/dss-core';
import { DssBoundaryIndex } from './dss-catalog-boundary';
import { pinDssCatalog } from './dss-catalog';

const revision = '1'.repeat(40);
const hash = (s: string) => createHash('sha256').update(s).digest('hex');
const square = (x: number, y: number, size: number) => [
  [x, y],
  [x + size, y],
  [x + size, y + size],
  [x, y + size],
  [x, y],
];
let dir: string, boundary: DssBoundaryIndex, pin: { revision: string; manifestSha256: string };
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'wolfari-dss-boundary-'));
  const sums = [];
  await writeFile(join(dir, 'COMMIT'), revision);
  for (let i = 1; i <= 34; i++) {
    const code = String(i).padStart(2, '0');
    const geometry = {
      type: 'Polygon',
      coordinates: [square(i === 1 ? 0 : i === 2 ? 8 : 2 * i, 0, i === 1 ? 10 : 2)],
    };
    if (i === 1) geometry.coordinates.push(square(2, 1, 2));
    const doc = JSON.stringify({
      type: 'FeatureCollection',
      features: [{ type: 'Feature', properties: { code }, geometry }],
    });
    const name = code + '_fixture.geojson';
    await writeFile(join(dir, name), doc);
    sums.push(name + ':' + hash(doc) + '\n');
  }
  pin = { revision, manifestSha256: hash(sums.join('')) };
  boundary = await DssBoundaryIndex.load(dir, pin);
});
afterAll(async () => {
  if (dir) await rm(dir, { recursive: true, force: true });
});
const evidence = {
  source: 'boundary',
  record_id: '01',
  revision,
  license: 'MIT',
  attribution: 'TEST_FIXTURE',
  fetched_at: null,
};
const unknown = {
  value: null,
  origin: 'PROVIDER',
  status: 'UNKNOWN',
  evidence: null,
  stale: null,
} as const;
function fixture(): PlanningFacts {
  return {
    version: 'dss-facts-v1',
    canonical_key: 'place-a',
    catalog_revision: 'facts-a',
    region: {
      ...unknown,
      value: { code: '01', boundary_revision: revision },
      status: 'SOURCE_SUPPORTED',
      evidence,
    },
    coordinates: {
      ...unknown,
      value: { latitude: 5, longitude: 5, quality: 'PROVIDER_REPORTED', pileup: false },
      status: 'SOURCE_SUPPORTED',
      evidence,
    },
    duration_minutes: { ...unknown, value: 45, status: 'SOURCE_SUPPORTED', evidence },
    hours: unknown,
  };
}
function storage(row: PlanningFacts | null) {
  const calls: unknown[][] = [];
  const db = {
    query: async <T extends Record<string, unknown>>(sql: string, params: unknown[] = []) => {
      calls.push(params);
      const rows = sql.includes('LEFT JOIN')
        ? [{ wolfari_key: 'place-a', province_code: '01', planning_facts: row }]
        : [{ id: 'fixture-snapshot' }];
      return { rows: rows as unknown as T[] };
    },
  };
  return { db, calls };
}
describe('DSS boundary + pinned catalog (TEST_FIXTURE)', () => {
  it('excludes holes, exact borders, overlapping province interiors and points beyond polygons', () => {
    expect(boundary.byPoint(4, 5)?.code).toBe('01');
    expect(boundary.byPoint(2, 3)).toBeNull();
    expect(boundary.byPoint(4, 0)).toBeNull();
    expect(boundary.byPoint(1, 9)).toBeNull();
    expect(boundary.byPoint(11, 0)).toBeNull();
  });
  it('requires both exact revision and content pin', async () => {
    await expect(DssBoundaryIndex.load(dir, { ...pin, revision: '0'.repeat(40) })).rejects.toThrow(
      'revision',
    );
    await expect(
      DssBoundaryIndex.load(dir, { ...pin, manifestSha256: '0'.repeat(64) }),
    ).rejects.toThrow('content');
  });
  it('pins active once, batches identity lookup, preserves distinct occurrences and user/legacy coordinates', async () => {
    const { db, calls } = storage(fixture());
    const catalog = await pinDssCatalog(db, boundary);
    const a = fixture(),
      b = fixture(),
      c = fixture();
    a.coordinates = {
      ...a.coordinates,
      origin: 'USER_OVERRIDE',
      value: { latitude: 1, longitude: 65, quality: 'USER_REPORTED', pileup: false },
    };
    a.hours = { ...a.hours, origin: 'USER_OVERRIDE' };
    b.coordinates = { ...a.coordinates, origin: 'LEGACY_UNVERIFIED' };
    c.region = unknown;
    const resolved = await catalog.resolve([
      { occurrenceId: 'a', facts: a },
      { occurrenceId: 'b', facts: b },
      { occurrenceId: 'c', facts: c },
    ]);
    expect(calls).toEqual([[], ['fixture-snapshot', ['place-a']]]);
    expect(resolved.map((i) => i.regionSource)).toEqual(['POLYGON', 'POLYGON', 'CATALOG_IDENTITY']);
    expect(resolved.map((i) => i.resolvedRegion?.code)).toEqual(['32', '32', '01']);
    expect(resolved[0].facts.coordinates).toEqual(a.coordinates);
    expect(resolved[0].facts.region.value?.code).toBe('32');
    expect(resolved[1].facts.coordinates).toEqual(b.coordinates);
    expect(resolved[0].facts.hours).toEqual(a.hours);
    expect(a.region.value?.code).toBe('01');
  });
  it('preserves saved facts and respects suspect coordinates on legacy rows', async () => {
    const catalog = await pinDssCatalog(storage(null).db, boundary);
    const a = fixture();
    a.region = { ...unknown, origin: 'LEGACY_UNVERIFIED' };
    a.coordinates = {
      ...a.coordinates,
      origin: 'LEGACY_UNVERIFIED',
      value: { ...a.coordinates.value!, pileup: true },
    };
    const [result] = await catalog.resolve([{ occurrenceId: 'x', facts: a }]);
    expect(result.resolvedRegion).toBeNull();
    expect(result.facts).toEqual(a);
  });
  it('does not restore a cleared user pin or its region from a fresh catalog', async () => {
    const catalog = await pinDssCatalog(storage(fixture()).db, boundary);
    const saved = fixture();
    saved.coordinates = { ...unknown, origin: 'USER_OVERRIDE' };
    saved.region = unknown;
    const [result] = await catalog.resolve([{ occurrenceId: 'cleared', facts: saved }]);
    expect(result.facts.coordinates).toEqual(saved.coordinates);
    expect(result.facts.region.value).toBeNull();
    expect(result.resolvedRegion).toBeNull();
    expect(result.regionSource).toBe('UNRESOLVED');
  });
  it('rejects mismatched identities and unavailable/pruned snapshots', async () => {
    const malformed = fixture();
    malformed.canonical_key = 'wrong';
    const first = await pinDssCatalog(storage(malformed).db, boundary);
    await expect(first.resolve([{ occurrenceId: 'x', facts: fixture() }])).rejects.toThrow(
      'identity',
    );
    const noRows = { query: async () => ({ rows: [] }) };
    await expect(pinDssCatalog(noRows, boundary, 'missing')).rejects.toThrow('unavailable');
    const { db } = storage(null);
    const cut = await pinDssCatalog(db, boundary);
    db.query = noRows.query;
    await expect(cut.resolve([{ occurrenceId: 'x', facts: fixture() }])).rejects.toThrow(
      'unavailable',
    );
  });
  it('fills missing hours from the curation release and marks uncited ones as estimates', async () => {
    const row = (hours_source: string) => ({
      wolfari_key: 'place-a',
      province_code: '01',
      planning_facts: null,
      hours: '08:00-17:00',
      hours_windows: [{ weekday: 1, start_minute: 480, end_minute: 1020 }],
      hours_source,
      hours_reference: 'way/1',
      hours_collected_on: '2026-11-21',
    });
    const read = async (source: string, facts: PlanningFacts) => {
      const db = {
        query: async <T extends Record<string, unknown>>(sql: string) => ({
          rows: (sql.includes('LEFT JOIN') ? [row(source)] : [{ id: 's' }]) as unknown as T[],
        }),
      };
      const catalog = await pinDssCatalog(db, boundary);
      return (await catalog.resolve([{ occurrenceId: 'a', facts }]))[0].facts.hours;
    };
    const cited = await read('openstreetmap', fixture());
    expect(cited).toMatchObject({
      status: 'SOURCE_SUPPORTED',
      stale: null,
      evidence: { source: 'openstreetmap', record_id: 'way/1', license: 'ODbL-1.0' },
    });
    expect(cited.value?.estimated).toBeUndefined();
    expect((await read('knowledge', fixture())).value?.estimated).toBe(true);
    const own = fixture();
    own.hours = { ...own.hours, origin: 'USER_OVERRIDE' };
    expect(await read('website', own)).toEqual(own.hours);
  });
});
