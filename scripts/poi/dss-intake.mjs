// File-only DSS intake. Signature-bound transactions allow resuming after interruption.
import { DuckDBInstance } from '@duckdb/node-api';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readFile, writeFile, mkdir, rename, stat } from 'node:fs/promises';
import { resolve, join, basename } from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { DSS_POLICY, DSS_SCOPE } from '@wolfari/dss-core';
import { parseCsv } from './csv.mjs';
import { applyOverride, parseOverrides } from './overrides.mjs';
import { parseAccessHours } from './dss-hours.mjs';
import { applyOfficialHours, registeredClaims } from './dss-hours-overlay.mjs';
import { classifyCategory } from './overture-taxonomy.mjs';

const options = Object.fromEntries(['raw','inputs','pbf','pbf-revision','out'].map(key => [key,{type:'string'}]));
const officialOptions = Object.fromEntries(['official-receipts','official-sha256','as-of'].map(key=>[key,{type:'string'}]));
const { values: args } = parseArgs({ options: {...options,...officialOptions} });
const overlayRequested = Object.keys(officialOptions).some(k=>args[k] !== undefined);
if (overlayRequested && Object.keys(officialOptions).some(k=>!args[k])) throw Error('Pin official receipts, SHA256 and as-of together');
for (const key of Object.keys(options)) if (!args[key]) throw Error('Missing --'+key);
const root = resolve(import.meta.dirname, '../..');
const input = name => join(resolve(args.inputs), name);
const out = name => join(resolve(args.out), name);
const raw = resolve(args.raw);
const pbf = resolve(args.pbf);
const quote = s => "'" + String(s).replaceAll("'", "''") + "'";
const pathSql = value => quote(resolve(value).replaceAll('\\','/'));
const json = async p => JSON.parse(await readFile(p,'utf8'));
const hash = async p => {
  const h = createHash('sha256');
  for await (const chunk of createReadStream(p)) h.update(chunk);
  return h.digest('hex');
};
const hex = s => createHash('sha256').update(s).digest('hex');
const cleanJson = obj => JSON.stringify(obj,(_,v) => typeof v === 'bigint' ? Number(v) : v,2);
await mkdir(args.out,{recursive:true});
const buildPath = input('manifest.json');
const legacy = await json(buildPath);
const rawManifest = await json(raw.replace(/\.parquet$/,'.manifest.json'));
const release = rawManifest.release;
const goldenFile = input(basename(legacy.golden.file));
const boundary = (await readFile(input('COMMIT'),'utf8')).trim();
if (!/^[a-f0-9]{40}$/.test(boundary) || !/^\d{4}-\d{2}-\d{2}$/.test(args['pbf-revision'])) throw Error('Invalid source revision');
if (legacy.release!==release || !rawManifest.createdAt || !Number.isFinite(Date.parse(rawManifest.createdAt))) throw Error('Raw/build release or fetched time mismatch');
const inputs = [raw, raw.replace(/\.parquet$/,'.manifest.json'),pbf,buildPath,goldenFile,input('golden-sources.parquet'),input('pois.parquet'),input('COMMIT'),
  ...legacy.provinces.files.map(r=>input(r.file)), ...['csv.mjs','overrides.mjs','overture-taxonomy.mjs','dss-intake.mjs','dss-hours.mjs','dss-overture.sql','dss-osm.sql','dss-catalog.sql'].map(f=>join(import.meta.dirname,f)),
  join(root,'data/poi/danang_golden.csv'),join(root,'data/poi/danang_golden.overrides.csv'),fileURLToPath(import.meta.resolve('@wolfari/dss-core'))];
const registryFile = join(import.meta.dirname,'dss-sources.json');
if (overlayRequested) inputs.push(registryFile,join(import.meta.dirname,'dss-hours-overlay.mjs'),join(import.meta.dirname,'dss-official-hours.mjs'));
async function fingerprint() {
  const result = {};
  for (const file of inputs) result[basename(file)] = await hash(file);
  if (overlayRequested) result.official_receipts = await hash(resolve(args['official-receipts']));
  return result;
}
const hashes = await fingerprint();
if (hashes[basename(raw)] !== rawManifest.sha256 || hashes[basename(raw)] !== legacy.raw.sha256 ||
    hashes['pois.parquet']!==legacy.outputs.pois.sha256 || hashes[basename(goldenFile)]!==legacy.golden.sha256) throw Error('Source checksum mismatch');
if (legacy.provinces.files.length!==34 || legacy.provinces.files.some(p=>hashes[p.file]!==p.sha256)) throw Error('Boundary checksum mismatch');
let officialClaims=[];
if (overlayRequested) {
  if (hashes.official_receipts!==args['official-sha256']) throw Error('Official receipt SHA256 mismatch');
  officialClaims=registeredClaims(await json(args['official-receipts']),await readFile(registryFile,'utf8'),args['as-of']);
}
const revision = hex(cleanJson({hashes,scope:DSS_SCOPE,policy:DSS_POLICY,osmRevision:args['pbf-revision'],officialAsOf:args['as-of']}));
const dbInstance = await DuckDBInstance.create(out('stage.duckdb'));
const db = await dbInstance.connect();
const run = sql => db.run(sql);
const rows = async sql => (await db.runAndReadAll(sql)).getRowObjects();
const emit = async (name,body) => { const tmp=out(name+'.partial');await writeFile(tmp,body); await rename(tmp,out(name)); };
const loadSql = async name => readFile(join(import.meta.dirname,name),'utf8');
await run("LOAD spatial; SET threads=4; SET memory_limit='3GB'; SET preserve_insertion_order=false");
await run('CREATE TABLE IF NOT EXISTS checkpoints(stage VARCHAR PRIMARY KEY, revision VARCHAR, completed_at TIMESTAMP)');
if ((await rows('SELECT * FROM checkpoints WHERE revision != '+quote(revision))).length) throw Error('Changed inputs; use a new output directory');
async function stage(name, fn) {
  if ((await rows('SELECT 1 FROM checkpoints WHERE stage='+quote(name))).length) { console.log('reuse',name);return; }
  console.log('begin', name,new Date().toISOString());
  await run('BEGIN');
  try { await fn(); await run('INSERT INTO checkpoints VALUES ('+quote(name)+','+quote(revision)+', current_timestamp)'); await run('COMMIT'); }
  catch(e){ await run('ROLLBACK');throw e; }
  console.log('complete',name,new Date().toISOString());
}
async function tableRows(name,columns,items) {
  await run('CREATE TABLE '+name+'('+columns+')');
  const app=await db.createAppender(name);
  for (const values of items) {
    for (const value of values) {
      if (value == null) app.appendNull();
      else app.appendVarchar(String(value));
    }
    app.endRow();
  }
  app.closeSync();
}
try {
  await stage('inputs', async()=>{
    await tableRows('scope','code VARCHAR PRIMARY KEY',DSS_SCOPE.map(x=>[x]));
    const polygons=[];
    for(const entry of legacy.provinces.files) {
      const collection=await json(input(entry.file));
      if(collection.features.length!==1)throw Error('Unexpected boundary FeatureCollection');
      const [{geometry,properties}] = collection.features;
      polygons.push([properties.code,JSON.stringify(geometry)]);
    }
    await tableRows('boundaries','code VARCHAR PRIMARY KEY, geometry_text VARCHAR',polygons);
    await run("CREATE TABLE prov AS SELECT code, ST_GeomFromGeoJSON(geometry_text) geom FROM boundaries");
    await run("CREATE TABLE zones AS SELECT code,geom,ST_Buffer(geom,300.0/111000) buffered FROM prov");
    await run("CREATE MACRO valid_coord(x,y) AS (isfinite(x) AND isfinite(y) AND x BETWEEN -180 AND 180 AND y BETWEEN -90 AND 90 AND (x<>0 OR y<>0))");
    const golden = parseCsv(await readFile(join(root,'data/poi/danang_golden.csv'),'utf8')).records;
    const overrides=parseOverrides(await readFile(join(root,'data/poi/danang_golden.overrides.csv'),'utf8'),new Set(golden.map(r=>r.wolfari_key)));
    if (overrides.errors.length) throw Error(overrides.errors.join('\n'));
    const archivedGolden=await json(goldenFile);
    const goldenRows=golden.map(r=>applyOverride(r,overrides.overrides.get(r.wolfari_key)));
    for(const r of goldenRows){const g=archivedGolden.find(x=>x.wolfari_key===r.wolfari_key);if(!g || Number(r.lat)!==g.latitude || Number(r.lon)!==g.longitude || r.category!==g.category || r.name_vi!==g.name_vi)throw Error('Golden changed: '+r.wolfari_key);}
    await tableRows('golden','wolfari_key VARCHAR PRIMARY KEY,name_vi VARCHAR,category VARCHAR,lat VARCHAR,lon VARCHAR,osm_ref VARCHAR,duration VARCHAR',goldenRows.map(r=>[r.wolfari_key,r.name_vi,r.category,r.lat,r.lon,r.osm_ref||null,r.typical_duration_min||null]));
    await run('CREATE VIEW raw AS SELECT * FROM read_parquet('+pathSql(raw)+')');
    await run('CREATE VIEW old AS SELECT * FROM read_parquet('+pathSql(input('pois.parquet'))+')');
    await run('CREATE VIEW old_golden_sources AS SELECT * FROM read_parquet('+pathSql(input('golden-sources.parquet'))+')');
    await run('CREATE VIEW pbf_source AS SELECT * FROM ST_ReadOSM('+pathSql(pbf)+')');
    const paths = await rows("SELECT DISTINCT array_to_string(taxonomy.hierarchy,'>') AS path FROM raw");
    await tableRows('taxonomy','path VARCHAR, category VARCHAR, excluded VARCHAR',paths.map(({path})=>{const c=classifyCategory(path);return[path,c.code,c.reason];}));
    if(Number((await rows('SELECT count(*) n FROM raw'))[0].n)!==rawManifest.rows)throw Error('Raw row reconciliation failed');
  });
  await stage('overture',async()=>{ await run(await loadSql('dss-overture.sql')); });
  await stage('osm',async()=>{ await run(await loadSql('dss-osm.sql')); });
  await stage('assignment', async()=>{
    await run("CREATE TABLE points AS SELECT source,source_id,ST_Point(longitude,latitude) pt,country FROM (SELECT * FROM ov_inputs UNION ALL BY NAME SELECT * FROM osm_inputs UNION ALL BY NAME SELECT 'golden' AS source,wolfari_key source_id,lon::DOUBLE longitude,lat::DOUBLE latitude,'VN' country FROM golden) WHERE valid_coord(longitude,latitude)");
    await run('CREATE TABLE inside AS SELECT source,source_id,min(code) province_code FROM points JOIN prov ON ST_Intersects(pt,geom) GROUP BY 1,2');
    await run("CREATE TABLE coast AS WITH remaining AS (SELECT p.* FROM points p ANTI JOIN inside USING(source,source_id) WHERE coalesce(country,'VN')='VN') SELECT source,source_id,arg_min(code,(ST_Distance(geom,pt),code)) province_code FROM remaining JOIN zones ON ST_Intersects(pt,buffered) GROUP BY 1,2");
    await run("CREATE TABLE assignment AS SELECT *,'polygon' AS assignment_method FROM inside UNION ALL SELECT *,'coast' AS assignment_method FROM coast");
  });
  await stage('catalog',async()=>{
    const rawHours=await rows('SELECT DISTINCT raw_hours FROM osm_inputs WHERE raw_hours IS NOT NULL');
    await tableRows('hours','raw_hours VARCHAR PRIMARY KEY,status VARCHAR,normalized VARCHAR',rawHours.map(({raw_hours})=>{
      const result=parseAccessHours(raw_hours);
      const windows=result.weekly?.flatMap(w=>w.end_day_offset?[{weekday:w.day,start_minute:w.opens,end_minute:1440},...(w.closes?[{weekday:w.day%7+1,start_minute:0,end_minute:w.closes}]:[])]:[{weekday:w.day,start_minute:w.opens,end_minute:w.closes}]);
      return[raw_hours,result.status,windows?JSON.stringify({raw:raw_hours,kind:'ACCESS',timezone:result.timezone,parser_version:result.parser_version,windows,exceptions:[]}):null];
    }));
    for(const [key,value] of Object.entries({catalog_rev:revision, boundary_rev:boundary,ov_release:release,osm_release:args['pbf-revision'],ov_fetched:rawManifest.createdAt}))await run('CREATE MACRO '+key+'() AS '+quote(value));
    await run(await loadSql('dss-catalog.sql'));
    if (overlayRequested) await applyOfficialHours(db, officialClaims);
  });
  const outputs={};
  for(const name of ['catalog','dispositions','field_evidence','possible_duplicates']){
    const final=out(name+'.parquet');
    await run('COPY (SELECT * FROM '+name+' ORDER BY ALL) TO '+pathSql(final+'.partial')+" (FORMAT PARQUET,COMPRESSION ZSTD)");
    await rename(final+'.partial',final);
    outputs[name]={file:basename(final),sha256:await hash(final),bytes:(await stat(final)).size,rows:Number((await rows('SELECT count(*) n FROM '+name))[0].n)};
  }
  const coverage=await rows('SELECT source,province_code,category,disposition,reason,count(*) AS n FROM dispositions GROUP BY ALL ORDER BY ALL');
  const fields=await rows("SELECT province_code,source_dataset,category,planning_facts->'hours'->>'status' hours_status,planning_facts->'duration_minutes'->>'status' duration_status,coord_pileup,count(*) n FROM catalog GROUP BY ALL ORDER BY ALL");
  const totals=await rows('SELECT source,disposition,count(*) n FROM dispositions GROUP BY ALL ORDER BY ALL');
  const scoped=await rows('SELECT province_code,count(*) n FROM catalog GROUP BY ALL ORDER BY ALL');
  const errors=await rows("SELECT 'duplicate mapping' defect FROM dispositions GROUP BY source,source_id HAVING count(*)<>1 UNION ALL SELECT 'invalid mapping' FROM dispositions d LEFT JOIN catalog c USING(wolfari_key) WHERE d.disposition IN ('accepted','merged') AND c.wolfari_key IS NULL UNION ALL SELECT 'bad identity' FROM catalog GROUP BY wolfari_key HAVING count(*)<>1 LIMIT 1");
  if(errors.length || scoped.length!==DSS_SCOPE.length)throw Error('Intake reconciliation failed '+cleanJson(errors));
  await emit('coverage.json',cleanJson({scoped,totals,coverage,fields}));
  if(cleanJson(hashes)!==cleanJson(await fingerprint())) throw Error('Inputs changed during run');
  await emit('manifest.json',cleanJson({schema:'dss-intake-v1',revision,official_overlay:overlayRequested?{sha256:args['official-sha256'],as_of:args['as-of'],claims:officialClaims.length}:null,source_releases:{overture:release,osm:args['pbf-revision'],boundary},scope:DSS_SCOPE,hashes,outputs,catalog_rows:scoped,source_dispositions:totals,coverage_sha256:await hash(out('coverage.json')), status:'COMPLETE_FILE_STAGE'}));
  console.log(cleanJson({revision,scoped,totals}));
} finally { db.closeSync();dbInstance.closeSync(); }
