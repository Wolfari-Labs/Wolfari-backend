import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, readdir, readFile } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { connectTravel, activateSnapshot } from '../../poi/poi-db.mjs';
import { buildComposite } from '../../poi/composite-build.mjs';
import { intake } from '../verification/intake-fixture.mjs';

const expected = '11f278ad6caffa01ab09fb04312155c6c38090cc44f99e06dcec371e678fda26';
async function pinOldTravel(directory) {
  if (!directory) throw Error('DSS_ROLLBACK_WORKTREE must contain the G2 Travel and shared package builds');
  const base=resolve(directory);
  const packages=(await readdir(join(base,'packages'),{withFileTypes:true})).filter(e=>e.isDirectory());
  const files=[];
  async function scan(dir) {
    for (const entry of await readdir(dir,{withFileTypes:true})) {
      const path=join(dir,entry.name);
      if (entry.isDirectory()) await scan(path);
      if (entry.isFile()) files.push(relative(base,path).replaceAll('\\','/'));
    }
  }
  await scan(join(base,'apps/travel-intelligence-service/dist'));
  for (const pkg of packages) {
    const path=join(base,'packages',pkg.name,'dist');
    try { await scan(path); } catch(e) { if(e.code!=='ENOENT') throw e; }
  }
  const executable=createHash('sha256'), normalized=createHash('sha256');
  for (const path of files.sort()) {
    const data=await readFile(join(base,path));
    const canonical=data.toString('utf8').replaceAll('\r\n','\n');
    executable.update(path+'\0').update(createHash('sha256').update(data).digest());
    normalized.update(path+'\0').update(createHash('sha256').update(canonical).digest());
  }
  assert.equal(files.length,250);
  assert.equal(normalized.digest('hex'),expected,'G2 executable differs from the pinned build');
  return {root:base,sha256:executable.digest('hex'),normalized:expected};
}
export async function exerciseRollback({
  trip,place,plan,effects,scope,createIntent,preview,apply,status,seenReceipt,firstDate,
  query,pass,database,restart,
}) {
  const baseline=await pinOldTravel(process.env.DSS_ROLLBACK_WORKTREE);
  const dir=await mkdtemp(join(tmpdir(),'wolfari-dss-rollback-'));
  await intake(dir);
  const c=await connectTravel(database);
  try {
    // Invoked exclusively by the random --dss-rollback launcher with its generated DB password.
    assert.equal(new URL(database).hostname,'127.0.0.1');
    assert.equal((await c.query('SELECT count(*)::int n FROM poi_snapshots')).rows[0].n,0);
    const base=(await c.query("INSERT INTO poi_snapshots(version,manifest,is_active) VALUES('p3-fixture-base','{}',true) RETURNING id")).rows[0].id;
    await c.query(`INSERT INTO pois(snapshot_id,wolfari_key,tier,name_vi,search_text,category,latitude,longitude,province_code,confidence,license,attribution)
      VALUES($1,'outside',9,'Fixture','fixture','market',19,105,NULL,0.7,'TEST_FIXTURE','TEST_FIXTURE')`,[base]);
    const candidate=await buildComposite(c,dir,'p3-fixture-candidate');
    await activateSnapshot(c,candidate.id,{intakeDir:dir});
    const t=await trip('rollback');
    const locations=[await place(t,41),await place(t,42)];
    const probe=() => preview(t,[scope(firstDate,locations.map(createIntent))]);
    const release=await probe();
    assert.equal(release.versions.catalog,candidate.id);
    assert.equal(release.versions.graph,'TEST_FIXTURE-dss-directed-v1');
    assert.ok(release.apply_groups.length);
    const key=randomUUID(), items=release.apply_groups.map(g=>g.item_id);
    const applied=await apply(release,items,key);
    status(applied,200);
    const beforePlan=await plan(t);
    status(beforePlan,200);
    const before=await effects(t);
    const saved=await seenReceipt(release.recommendation_id);
    assert.equal(saved.status,'APPLIED');
    async function stored() {
      return query('trip','SELECT proposal,evidence_hash,apply_outcome,apply_fingerprint FROM recommendation_receipts WHERE id=$1',[release.recommendation_id]);
    }
    const beforeEvidence=await stored();
    await activateSnapshot(c,base,{rollbackFrom:candidate.id});
    assert.deepEqual((await c.query('SELECT action FROM dss_snapshot_transitions ORDER BY id')).rows,
      [{action:'activate'},{action:'rollback'}]);
    await restart({OSRM_DRIVING_GRAPH_REVISION:'TEST_FIXTURE-prior-graph',OSRM_DRIVING_PROFILE_REVISION:'TEST_FIXTURE-prior-profile'},baseline.root);
    t.plan_version=before.plan_version;
    const fresh=await probe();
    assert.equal(fresh.versions.catalog,base);
    assert.equal(fresh.versions.graph,'TEST_FIXTURE-prior-graph');
    assert.equal(fresh.versions.profile,'TEST_FIXTURE-prior-profile');
    const oldKeys=new Set(release.provider_evidence.filter(e=>e.source==='OSRM').map(e=>e.id));
    const newKeys=fresh.provider_evidence.filter(e=>e.source==='OSRM').map(e=>e.id);
    assert.ok(oldKeys.size && newKeys.length && newKeys.every(k=>!oldKeys.has(k)));
    assert.deepEqual((await plan(t)).body.data,beforePlan.body.data);
    assert.deepEqual(await effects(t),before);
    assert.deepEqual(await stored(),beforeEvidence);
    assert.deepEqual((await apply(release,items,key)).body.data,applied.body.data);
    assert.deepEqual(await pinOldTravel(baseline.root),baseline);
    console.log(JSON.stringify({fixture:'TEST_FIXTURE',previous_executable_sha256:baseline.sha256,
      graph_before:release.versions.graph,graph_after:fresh.versions.graph,
      catalogue_before:candidate.id,catalogue_after:base,readback_unchanged:true}));
    pass('P3-09 G2 Travel executable, dataset rollback and graph namespace change preserve previously applied Plan/evidence and idempotency');
  } finally { await c.end(); }
}
