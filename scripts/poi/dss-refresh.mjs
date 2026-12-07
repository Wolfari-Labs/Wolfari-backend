// One finite refresh tick. Source discovery observes release pointers and never publishes them.
import { mkdir } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { DSS_POLICY } from '@wolfari/dss-core';
import { runJobs } from './dss-enrichment.mjs';

const week = 7 * 86400000;
const releaseSources = {
  overture: 'https://stac.overturemaps.org/catalog.json',
  osm: 'https://download.geofabrik.de/asia/vietnam-latest.osm.pbf.md5',
};
async function discover(source, address) {
  const response = await fetch(address,{signal:AbortSignal.timeout(10000),redirect:'error'});
  if (!response.ok) throw Error('HTTP_' + response.status);
  let size=0;
  const chunks=[];
  for await (const chunk of response.body) {
    size+=chunk.length;
    if (size>1048576) throw Error('RESPONSE_LIMIT');
    chunks.push(chunk);
  }
  const body=Buffer.concat(chunks).toString('utf8');
  const value=source==='overture'?JSON.parse(body).latest:body.trim().split(/\s+/)[0];
  const pattern=source==='overture'?/^\d{4}-\d\d-\d\d\.\d+$/:/^[a-f0-9]{32}$/i;
  if (!pattern.test(value)) throw Error('RELEASE_METADATA_INVALID');
  return value;
}
export async function checkReleases(dir, {lookup=discover, now=Date.now, statusOnly=false}={}) {
  const db=new DatabaseSync(join(dir,'releases.sqlite'));
  db.exec(`PRAGMA busy_timeout=2000;
    CREATE TABLE IF NOT EXISTS release_source(source TEXT PRIMARY KEY,verified_at INTEGER,revision TEXT,
        next_check INTEGER NOT NULL,attempts INTEGER NOT NULL,outcome TEXT,reason TEXT);
    CREATE TABLE IF NOT EXISTS release_observation(source TEXT NOT NULL,checked_at INTEGER NOT NULL,
        revision TEXT NOT NULL,PRIMARY KEY(source,checked_at));`);
  try {
    if (!statusOnly) for (const [source,address] of Object.entries(releaseSources)) {
      db.exec('BEGIN IMMEDIATE');
      try {
        const old=db.prepare('SELECT * FROM release_source WHERE source=?').get(source);
        const at=now();
        if (!old || at>=old.next_check) {
          let revision=old?.revision ?? null;
          let verifiedAt=old?.verified_at ?? null;
          let attempts=old?.attempts ?? 0;
          let next=at+week, reason=null, outcome;
          try {
            const value=await lookup(source,address);
            outcome=revision && value!==revision?'CHANGED':'OBSERVED';
            revision=value; verifiedAt=at; attempts=0;
            db.prepare('INSERT INTO release_observation VALUES(?,?,?)').run(source,at,value);
          } catch (error) {
            reason=/^(HTTP_\d{3}|RESPONSE_LIMIT|RELEASE_METADATA_INVALID)$/.test(error.message)?error.message:'SOURCE_ERROR';
            attempts++;
            if (attempts<=DSS_POLICY.enrichmentRetries) {
              next=at+Math.ceil(2**attempts*1000+Math.random()*1000); outcome='RETRY';
            } else { outcome='FAILED_CYCLE'; attempts=0; }
          }
          db.prepare('INSERT OR REPLACE INTO release_source VALUES(?,?,?,?,?,?,?)')
            .run(source,verifiedAt,revision,next,attempts,outcome,reason);
        }
        db.exec('COMMIT');
      } catch (error) { db.exec('ROLLBACK'); throw error; }
    }
    return db.prepare('SELECT * FROM release_source ORDER BY source').all();
  } finally { db.close(); }
}
if (process.argv[1] && import.meta.url===pathToFileURL(resolve(process.argv[1])).href) {
  const [command, location]=process.argv.slice(2);
  if (!location || !['tick','status'].includes(command)) throw Error('Usage: dss-refresh.mjs tick|status <state-dir>');
  const dir=resolve(location);
  await mkdir(dir,{recursive:true});
  const releases=await checkReleases(dir,{statusOnly:command==='status'});
  const {filename,rows}=await runJobs(command==='status'?'status':'schedule',dir);
  console.log(JSON.stringify({releases,jobs:rows.map(r=>({region:r.result.region,field:r.result.field,state:r.state,
    attempts:r.attempts,next_try:r.next_try,fetched_at:r.result.fetched_at,status:r.result.status})),artifact:rows.length?filename:null}));
  if (releases.some(r=>['FAILED_CYCLE','RETRY'].includes(r.outcome)) || rows.some(r=>r.state==='RETRY')) process.exitCode=2;
}
