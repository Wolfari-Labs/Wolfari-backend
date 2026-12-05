// Read-only independent receipt verification. Does not attach or mutate a target DB.
import assert from 'node:assert/strict';
import { createReadStream } from 'node:fs';
import { readFile,stat } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { resolve,basename } from 'node:path';
import { DuckDBInstance } from '@duckdb/node-api';
import { DSS_SCOPE } from '@wolfari/dss-core';

const dir=process.argv[2];
if(!dir)throw Error('Usage: node scripts/poi/dss-inspect.mjs <complete-output-dir>');
const file=name=>resolve(dir,name);
async function digest(name){ const h=createHash('sha256');for await (const b of createReadStream(file(name)))h.update(b);return h.digest('hex'); }
const manifestHash=await digest('manifest.json');
const m=JSON.parse(await readFile(file('manifest.json'),'utf8'));
assert.equal(m.status,'COMPLETE_FILE_STAGE');
assert.deepEqual([...m.scope].sort(),[...DSS_SCOPE].sort());
const instance=await DuckDBInstance.create(':memory:');const c=await instance.connect();
async function verifyArtifacts() {
  for(const [table,entry] of Object.entries(m.outputs)){
    assert.ok(['catalog','dispositions','field_evidence','possible_duplicates'].includes(table));
    assert.equal(basename(entry.file),entry.file);assert.equal(entry.file,table+'.parquet');
    assert.equal(await digest(entry.file),entry.sha256);
    assert.equal((await stat(file(entry.file))).size,entry.bytes);
  }
  assert.equal(await digest('coverage.json'),m.coverage_sha256);
  assert.equal(await digest('manifest.json'),manifestHash);
}
const rows=async q=>(await c.runAndReadAll(q)).getRowObjects();
try{
 await verifyArtifacts();
 for(const [name,entry] of Object.entries(m.outputs)){
   const path=file(entry.file).replaceAll('\\','/').replaceAll("'","''");
   await c.run("CREATE VIEW "+name+" AS SELECT * FROM read_parquet('"+path+"')");
   assert.equal(Number((await rows('SELECT count(*) AS n FROM '+name))[0].n),entry.rows);
 }
 const bad=async q=>assert.equal((await rows(q+' LIMIT 1')).length,0,q);
 await bad('SELECT 1 FROM dispositions GROUP BY source,source_id HAVING count(*)<>1');
 await bad('SELECT 1 FROM catalog GROUP BY wolfari_key HAVING count(*)<>1');
 await bad("SELECT 1 FROM dispositions d LEFT JOIN catalog c USING(wolfari_key) WHERE d.disposition IN ('accepted','merged') AND c.wolfari_key IS NULL");
 await bad("SELECT 1 FROM catalog c LEFT JOIN dispositions d ON c.wolfari_key=d.wolfari_key AND d.disposition='accepted' WHERE d.source_id IS NULL");
 await bad("SELECT 1 FROM catalog WHERE latitude IS NULL OR longitude IS NULL OR NOT isfinite(latitude) OR NOT isfinite(longitude) OR abs(latitude)>90 OR abs(longitude)>180 OR (latitude=0 AND longitude=0)");
 await bad("SELECT 1 FROM catalog WHERE (planning_facts->>'version') IS DISTINCT FROM 'dss-facts-v1' OR (planning_facts->>'canonical_key') IS DISTINCT FROM wolfari_key OR (planning_facts->'region'->'value'->>'code') IS DISTINCT FROM province_code OR (planning_facts->'coordinates'->'value'->>'pileup')::BOOLEAN IS DISTINCT FROM coord_pileup");
 await bad("SELECT 1 FROM catalog WHERE (planning_facts->'hours'->>'status')='SOURCE_SUPPORTED' AND (json_type(planning_facts,'$.hours.value.windows') IS DISTINCT FROM 'ARRAY' OR nullif(planning_facts->'hours'->'value'->>'raw','') IS NULL)");
 await bad("SELECT 1 FROM catalog WHERE operating_status='permanently_closed' AND discoverable");
 const regions=await rows("SELECT province_code,count(*)::INTEGER n,count(*) FILTER(WHERE planning_facts->'hours'->>'status'='SOURCE_SUPPORTED')::INTEGER hours_supported FROM catalog GROUP BY ALL ORDER BY province_code");
 const sourceRows=await rows("SELECT source,count(*)::INTEGER n,count(DISTINCT source_id)::INTEGER unique_ids FROM dispositions GROUP BY ALL ORDER BY source");
 assert.deepEqual(regions.map(r=>r.province_code),[...DSS_SCOPE].sort());
 assert.deepEqual(regions.map(({province_code,n})=>({province_code,n})),m.catalog_rows);
 assert.equal(sourceRows.reduce((sum,r)=>sum+r.n,0),m.outputs.dispositions.rows);
 await verifyArtifacts();
 console.log(JSON.stringify({manifest_sha256:manifestHash,revision:m.revision,regions,sourceRows,outputs:m.outputs},null,2));
}finally{c.closeSync();instance.closeSync();}
