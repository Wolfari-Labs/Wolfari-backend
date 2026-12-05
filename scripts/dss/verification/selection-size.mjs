import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { writeFile } from 'node:fs/promises';
import { DSS_SCOPE } from '@wolfari/dss-core';
import { connectTravel, travelUrl } from '../../poi/poi-db.mjs';
const { values } = parseArgs({
  options: { env: { type: 'string' }, version: { type: 'string' }, output: { type: 'string' } },
});
if (!values.env || !values.version || !values.output)
  throw Error('Use --env, --version and --output');
const require = createRequire(import.meta.url);
const { catalogSnapshot } = require(
  resolve('apps/travel-intelligence-service/dist/poi-catalog.js'),
);
const { signPlaceSelection } = require(resolve('packages/common/dist/place-selection.js'));
const c = await connectTravel(await travelUrl(values.env), { statementTimeout: '30min' });
try {
  await c.query('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
  const snap = (
    await c.query(
      'SELECT id,created_at,manifest FROM poi_snapshots WHERE version=$1 AND NOT is_active',
      [values.version],
    )
  ).rows[0];
  assert.equal(snap.manifest.kind, 'dss-composite-v1');
  assert.equal(snap.manifest.status, 'complete');
  await c.query(
    `DECLARE tokens NO SCROLL CURSOR FOR
  SELECT wolfari_key,name_vi,address,latitude::float8,longitude::float8,category,fetched_at,attribution,planning_facts
  FROM pois WHERE snapshot_id=$1 AND province_code=ANY($2)`,
    [snap.id, DSS_SCOPE],
  );
  const secret = randomBytes(32).toString('hex');
  const report = {
    snapshot_id: snap.id,
    checked: 0,
    max_token_chars: 0,
    above_16000: 0,
    max_hours_raw_utf8_bytes: 0,
    max_facts_utf8_bytes: 0,
  };
  const actor = '01234567-89ab-4def-8123-456789abcdef',
    trip = 'fedcba98-7654-4321-8abc-def012345678',
    expires = 9999999999999;
  while (true) {
    const { rows } = await c.query('FETCH FORWARD 1024 FROM tokens');
    if (!rows.length) break;
    for (const row of rows) {
      assert.ok(row.planning_facts);
      const place = catalogSnapshot({ ...row, snapshot_at: snap.created_at });
      const n = signPlaceSelection({ actor, trip, expires, place }, secret).length;
      report.checked++;
      if (n > 16000) report.above_16000++;
      report.max_token_chars = Math.max(n, report.max_token_chars);
      report.max_hours_raw_utf8_bytes = Math.max(
        report.max_hours_raw_utf8_bytes,
        Buffer.byteLength(place.planning_facts.hours.value?.raw ?? ''),
      );
      report.max_facts_utf8_bytes = Math.max(
        report.max_facts_utf8_bytes,
        Buffer.byteLength(JSON.stringify(place.planning_facts)),
      );
    }
  }
  await c.query('COMMIT');
  assert.equal(report.checked, snap.manifest.inputs.catalog.rows);
  await writeFile(values.output, JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
  console.log(JSON.stringify(report));
  assert.equal(report.above_16000, 0);
} finally {
  await c.end();
}
