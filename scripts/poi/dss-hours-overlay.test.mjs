import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { DuckDBInstance } from '@duckdb/node-api';
import { extractOfficialHours } from './dss-enrichment.mjs';
import { applyOfficialHours, registeredClaims } from './dss-hours-overlay.mjs';

const owner = {
  region: '48',
  wolfari_key: 'fixture-1',
  url: 'https://example.org/fixture',
  entity_names: ['Fixture Museum'],
  attribution: 'TEST_FIXTURE',
  field: 'access_hours',
};
const registry = JSON.stringify({ operators: [owner] });
const regular = { dayOfWeek: 'Monday', opens: '09:00', closes: '17:00' };
const named = (special) =>
  '<script type="application/ld+json">' +
  JSON.stringify({
    name: 'Fixture Museum',
    openingHoursSpecification: regular,
    specialOpeningHoursSpecification: special,
  }) +
  '</script>';
const closed = {
  validFrom: '2026-12-07',
  validThrough: '2026-12-07',
  opens: '00:00',
  closes: '00:00',
};
const shortened = {
  validFrom: '2026-12-14',
  validThrough: '2026-12-15',
  opens: '10:00',
  closes: '12:30',
};
const sha = (s) => createHash('sha256').update(s).digest('hex');
function receipt(html) {
  const revision = 'fixture-rev';
  return {
    k: sha(JSON.stringify([owner, revision, sha(registry)])),
    revision,
    state: 'DONE',
    result: {
      ...owner,
      revision,
      fetched_at: '2026-11-01T00:00:00Z',
      response_sha256: sha(html),
      ...extractOfficialHours(html, owner),
    },
  };
}
const asOf = '2026-12-05T00:00:00Z';
test('civil-date closures and revised visiting hours replace the weekly schedule for only their dates', () => {
  const r = receipt(named([closed, shortened]));
  const [claim] = registeredClaims([r], registry, asOf);
  assert.equal(claim.stale, true);
  assert.deepEqual(claim.value.exceptions, [
    { date: '2026-12-07', windows: [] },
    { date: '2026-12-14', windows: [{ start_minute: 600, end_minute: 750 }] },
    { date: '2026-12-15', windows: [{ start_minute: 600, end_minute: 750 }] },
  ]);
  assert.deepEqual(claim.value.windows, [{ weekday: 1, start_minute: 540, end_minute: 1020 }]);
  assert.ok(claim.value.raw.includes('2026-12-07'));
});
test('invalid date, overlapping hours or mixed closed/open claims stay unresolved', () => {
  for (const specs of [
    [{ ...closed, validFrom: '2026-02-30' }],
    [closed, { ...closed, opens: '12:00', closes: '14:00' }],
    [shortened, { ...shortened, opens: '11:00' }],
    [{ ...shortened, closes: '08:00' }],
  ]) {
    assert.equal(extractOfficialHours(named(specs), owner).status, 'PARSE_FAILED');
  }
});
test('operator/site/region, job identity, timestamp and positive status are checked', () => {
  const r = receipt(named([closed]));
  assert.deepEqual(registeredClaims([{ ...r, state: 'BLOCKED' }], registry, asOf), []);
  for (const patch of [
    { region: '01' },
    { url: 'https://example.org/unbound' },
    { wolfari_key: 'other' },
    { fetched_at: '2030-01-01T00:00:00Z' },
  ]) {
    assert.throws(() =>
      registeredClaims([{ ...r, result: { ...r.result, ...patch } }], registry, asOf),
    );
  }
  assert.throws(() => registeredClaims([{ ...r, k: 'different' }], registry, asOf));
});
test('positive operator evidence flows into the catalog and source ledger; conflicts retain both source traces', async () => {
  const db = await DuckDBInstance.create(':memory:');
  const c = await db.connect();
  try {
    await c.run(
      'CREATE TABLE catalog(wolfari_key VARCHAR,province_code VARCHAR,planning_facts JSON); CREATE TABLE field_evidence(wolfari_key VARCHAR,source_id VARCHAR,source VARCHAR,source_release VARCHAR,kind VARCHAR,raw VARCHAR,status VARCHAR,normalized VARCHAR);',
    );
    const old = {
      origin: 'PROVIDER',
      status: 'NOT_FETCHED',
      value: null,
      evidence: null,
      stale: null,
    };
    const insert = await c.prepare('INSERT INTO catalog VALUES($1,$2,$3::JSON)');
    for (const [k, code] of [
      ['fixture-1', '48'],
      ['fixture-2', '01'],
      ['fixture-3', '48'],
    ]) {
      insert.bindVarchar(1, k);
      insert.bindVarchar(2, code);
      insert.bindVarchar(3, JSON.stringify({ hours: old }));
      await insert.run();
    }
    const claims = registeredClaims([receipt(named([closed]))], registry, asOf);
    const conflict = structuredClone(claims[0]);
    conflict.key = 'fixture-3';
    const existing = {
      ...claims[0].value,
      windows: [{ weekday: 1, start_minute: 480, end_minute: 1020 }],
    };
    const prep = await c.prepare(
      "UPDATE catalog SET planning_facts=$1::JSON WHERE wolfari_key='fixture-3'",
    );
    prep.bindVarchar(
      1,
      JSON.stringify({ hours: { ...old, status: 'SOURCE_SUPPORTED', value: existing } }),
    );
    await prep.run();
    await c.run(
      "INSERT INTO field_evidence VALUES ('fixture-3','node/1','osm','fixture','ACCESS','Mo 08:00-17:00','SOURCE_SUPPORTED',NULL)",
    );
    assert.equal(await applyOfficialHours(c, [...claims, conflict]), 2);
    const rows = (
      await c.runAndReadAll(
        'SELECT wolfari_key,planning_facts::VARCHAR facts FROM catalog ORDER BY 1',
      )
    )
      .getRowObjects()
      .map((r) => JSON.parse(r.facts).hours);
    assert.equal(rows[0].value.exceptions[0].windows.length, 0);
    assert.equal(rows[0].stale, true);
    assert.equal(rows[0].evidence.evidence_hash, claims[0].evidence.evidence_hash);
    assert.deepEqual(rows[1], old);
    assert.equal(rows[2].status, 'CONFLICT');
    assert.equal(rows[2].value, null);
    assert.equal(
      Number((await c.runAndReadAll('SELECT count(*) n FROM field_evidence')).getRowObjects()[0].n),
      3,
    );
  } finally {
    c.closeSync();
    db.closeSync();
  }
});
