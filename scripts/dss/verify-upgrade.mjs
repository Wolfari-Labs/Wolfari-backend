// Reconcile the isolated P1 upgrade, preserving a pre-upgrade Trip row and POI.
import assert from 'node:assert/strict';
import { migrationFiles, connectDatabase, history, migrate } from '../migrations.mjs';
import { createHash } from 'node:crypto';
const tripId = '20261205-0000-4000-8000-000000000001';
const actor = '20261205-0000-4000-8000-000000000002';
const loc = '20261205-0000-4000-8000-000000000003';
const snap = '20261205-0000-4000-8000-000000000004';
for (const service of ['trip','travel']) {
  const url = process.env[service.toUpperCase()+'_DATABASE_URL'];
  assert.equal(new URL(url).host, '127.0.0.1:35432');
  const files = await migrationFiles(service);
  const fingerprint = items => createHash('sha256').update(items.map(f=>f.sql).join('\0')).digest('hex');
  const hash = fingerprint(files);
  const client = await connectDatabase(service,url);
  try {
    const applied = await history(client,files);
    if (!applied.includes(files.at(-1).version)) {
      const baseline = service === 'trip' ? 7 : 6;
      if (applied.length < baseline) await migrate(service,url,files.slice(0,baseline));
      await client.query('BEGIN');
      if (service==='trip') {
        await client.query(`INSERT INTO trips(id,name,start_at,end_at,timezone,created_by_user_id)
          VALUES ($1,'TEST_FIXTURE legacy',now(),now()+interval '1 day','Asia/Ho_Chi_Minh',$2) ON CONFLICT DO NOTHING`,[tripId,actor]);
        await client.query(`INSERT INTO selected_locations(id,trip_id,name,latitude,longitude,opening_hours,created_by_user_id)
          VALUES($1,$2,'TEST_FIXTURE legacy',16.1,108.2,'[{"weekday":1,"opens_at":"08:00","closes_at":"09:00"}]',$3) ON CONFLICT DO NOTHING`,[loc,tripId,actor]);
      } else {
        await client.query(`INSERT INTO poi_snapshots(id,version,manifest) VALUES ($1,'test-fixture-p1-legacy','{"kind":"TEST_FIXTURE"}') ON CONFLICT DO NOTHING`,[snap]);
        await client.query(`INSERT INTO pois(snapshot_id,wolfari_key,tier,name_vi,search_text,category,latitude,longitude,confidence,license)
          VALUES($1,'legacy-null',9,'TEST_FIXTURE','test','other',16,108,1,'fixture') ON CONFLICT DO NOTHING`,[snap]);
      }
      await client.query('COMMIT');
    }
    const versions=await migrate(service,url,files);
    assert.deepEqual(await migrate(service,url,files),versions);
    if (service==='trip') {
      const {rows:[row]}=await client.query('SELECT latitude::float8,opening_hours,planning_facts FROM selected_locations WHERE id=$1',[loc]);
      assert.equal(row.latitude,16.1); assert.equal(row.opening_hours[0].opens_at,'08:00'); assert.equal(row.planning_facts,null);
    } else {
      const {rows:[row]}=await client.query('SELECT province_code,planning_facts,discoverable FROM pois WHERE snapshot_id=$1',[snap]);
      assert.deepEqual(row,{province_code:null,planning_facts:null,discoverable:true});
    }
    assert.equal(fingerprint(await migrationFiles(service)),hash);
    console.log(service,versions.join(','),'legacy row and idempotent retry PASS',hash);
  } finally {await client.end();}
}
