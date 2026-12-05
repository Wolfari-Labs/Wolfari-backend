import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { checkCompleteWitness } from './witness.mjs';

const input = JSON.parse(
  readFileSync(new URL('./fixtures/foundation.json', import.meta.url), 'utf8'),
);
const require = createRequire(import.meta.url);
const core = require(
  process.env.DSS_CORE_DIST
    ? resolve(process.env.DSS_CORE_DIST)
    : '../../../packages/dss-core/dist/index.js',
);
const field = (value, origin = 'PROVIDER') => ({
  value,
  origin,
  status: value === null ? 'NOT_FETCHED' : 'SOURCE_SUPPORTED',
  evidence:
    value === null
      ? null
      : {
          source: 'TEST_FIXTURE',
          record_id: 'synthetic-1',
          revision: input.data_revision,
          license: 'TEST_FIXTURE',
          attribution: input.attribution,
          fetched_at: input.fetched_at,
        },
  stale: false,
});
const region = (code) => ({ code, boundary_revision: input.boundary_revision });
const makeFacts = (r) => ({
  version: 'dss-facts-v1',
  canonical_key: 'test-fixture:' + r.province_code,
  catalog_revision: input.data_revision,
  coordinates: field({
    latitude: r.latitude,
    longitude: r.longitude,
    quality: 'PROVIDER_REPORTED',
    pileup: false,
  }),
  region: field(region(r.province_code)),
  hours: field(null),
  duration_minutes: field(45),
});
const unexpected = () => assert.fail('Unexpected fallback');
test('only six supported codes, including leading zero and exact pinned polygon revision', () => {
  assert.deepEqual([...core.DSS_SCOPE].sort(), input.regions.map((r) => r.province_code).sort());
  assert.equal(input.evidence_class, 'TEST_FIXTURE');
  assert.equal(input.boundary_revision, '8b78ba5118715e1fa81769286724db79346abf52');
});
for (const r of input.regions)
  test(r.province_code + ' positive reorder witness, independent identity and region paths', () => {
    const facts = makeFacts(r);
    assert.deepEqual(
      core.resolveRegion(facts, input.boundary_revision, unexpected, unexpected),
      region(r.province_code),
    );
    facts.region.value.boundary_revision = 'old';
    assert.deepEqual(
      core.resolveRegion(
        facts,
        input.boundary_revision,
        (key) => {
          assert.equal(key, facts.canonical_key);
          return region(r.province_code);
        },
        unexpected,
      ),
      region(r.province_code),
    );
    assert.deepEqual(
      core.resolveRegion(
        facts,
        input.boundary_revision,
        () => null,
        (lat, lon) => {
          assert.equal(lat, r.latitude);
          assert.equal(lon, r.longitude);
          return region(r.province_code);
        },
      ),
      region(r.province_code),
    );
    // Separate visit identity survives two uses of the same museum node.
    assert.notDeepEqual(
      input.day.by_occurrence.map((v) => v.id),
      input.day.witness.map((v) => v.id),
    );
    assert.deepEqual(checkCompleteWitness(input.day, input.day.witness), []);
  });
test('reference checker rejects missing IDs, duplicate occurrence, moved anchor and short transfer', () => {
  const day = input.day;
  assert.deepEqual(checkCompleteWitness(day, []).sort(), [
    'MISSING:anchor',
    'MISSING:early',
    'MISSING:late',
  ]);
  const duplicate = [...day.witness, day.witness[2]];
  assert.ok(checkCompleteWitness(day, duplicate).includes('REPEATED:late'));
  const swapped = structuredClone(day.witness);
  swapped[1].start = '2026-12-05T09:41:00+07:00';
  assert.ok(checkCompleteWitness(day, swapped).includes('MOVED_FIXED:anchor'));
  swapped[2].start = '2026-12-05T10:19:59.999+07:00';
  assert.ok(checkCompleteWitness(day, swapped).includes('TRANSFER_DEFICIT:late'));
});
test('unknown directed leg, touching boundary, true zero, split opening, overnight window', () => {
  const day = structuredClone(input.day);
  day.directed_seconds[1][0] = null;
  assert.ok(checkCompleteWitness(day, day.witness).includes('ROUTE_UNCHECKED:late'));
  day.directed_seconds[1][0] = 0;
  day.by_occurrence[0].windows = [['2026-12-05T10:10:00+07:00', '2026-12-05T10:40:00+07:00']];
  day.witness[2] = {
    id: 'late',
    start: '2026-12-05T10:10:00+07:00',
    end: '2026-12-05T10:40:00+07:00',
  };
  assert.deepEqual(checkCompleteWitness(day, day.witness), []);
  day.by_occurrence[0].windows = [
    ['2026-12-05T10:10:00+07:00', '2026-12-05T10:30:00+07:00'],
    ['2026-12-05T10:31:00+07:00', '2026-12-05T11:00:00+07:00'],
  ];
  assert.ok(checkCompleteWitness(day, day.witness).includes('OUTSIDE_OPENING:late'));
  day.by_occurrence[0].windows = null;
  assert.ok(checkCompleteWitness(day, day.witness).includes('HOURS_UNCHECKED:late'));
  day.by_occurrence[0].windows = [['2026-12-04T23:00:00+07:00', '2026-12-05T11:00:00+07:00']];
  assert.deepEqual(checkCompleteWitness(day, day.witness), []);
});
test('all v1 duration estimates, exclusions, interval precedence and subminute precision', () => {
  for (const [taxonomy, minutes] of Object.entries(input.duration_policy_v1))
    assert.deepEqual(core.duration({ taxonomy }), {
      minutes,
      origin: 'POLICY_ESTIMATE',
      policy: 'dss-duration-v1',
    });
  for (const taxonomy of [...input.no_automatic_duration, 'constructor', 'future_taxonomy'])
    assert.deepEqual(core.duration({ taxonomy }), { minutes: null, origin: 'NEEDS_DURATION' });
  const interval = { startMs: 100, endMs: 90100, movable: false };
  assert.deepEqual(core.duration({ interval, taxonomy: 'museum', overrideMinutes: 15 }), {
    minutes: 1.5,
    origin: 'INTERVAL',
  });
  interval.movable = true;
  assert.deepEqual(core.duration({ interval, taxonomy: 'museum', savedMinutes: 99 }), {
    minutes: 1.5,
    origin: 'INTERVAL',
  });
  assert.deepEqual(core.duration({ interval, taxonomy: 'museum', overrideMinutes: 15 }), {
    minutes: 15,
    origin: 'USER_OVERRIDE',
  });
});
test('failed refresh retains existing field, legacy and user values, and distinct place keys', () => {
  const saved = makeFacts(input.regions[0]),
    next = structuredClone(saved);
  const originalHours = {
    kind: 'ACCESS',
    raw: 'Mo-Fr 09:00-12:00,13:00-18:00',
    timezone: 'Asia/Ho_Chi_Minh',
    parser_version: 'TEST_FIXTURE',
    windows: [
      { weekday: 1, start_minute: 540, end_minute: 720 },
      { weekday: 1, start_minute: 780, end_minute: 1080 },
    ],
    exceptions: [{ date: '2026-12-25', windows: [] }],
  };
  saved.hours = field(originalHours);
  saved.hours.stale = true;
  next.hours.status = 'PARSE_FAILED';
  next.catalog_revision = 'TEST_FIXTURE-R2';
  saved.coordinates.origin = 'LEGACY_UNVERIFIED';
  saved.duration_minutes = field(12, 'USER_OVERRIDE');
  next.coordinates.value.latitude += 0.1;
  next.duration_minutes.value = 90;
  const result = core.resolveFacts(saved, next);
  for (const key of ['coordinates', 'hours', 'duration_minutes'])
    assert.deepEqual(result[key], saved[key]);
  assert.equal(result.catalog_revision, next.catalog_revision);
  next.canonical_key = 'ambiguous-alias';
  assert.deepEqual(core.resolveFacts(saved, next), saved);
});
test('suspect/pileup, missing and invalid coordinates never enter polygon fallback', () => {
  for (const coordinates of [
    null,
    { latitude: 0, longitude: 0 },
    { latitude: -91, longitude: 105 },
    { latitude: 16, longitude: Infinity },
    { latitude: 16, longitude: 108, quality: 'SUSPECT' },
    { latitude: 16, longitude: 108, pileup: true },
  ]) {
    const facts = makeFacts(input.regions[4]);
    facts.coordinates.value = coordinates && { ...facts.coordinates.value, ...coordinates };
    facts.region = field(null);
    assert.equal(
      core.resolveRegion(facts, input.boundary_revision, () => null, unexpected),
      null,
    );
  }
});
