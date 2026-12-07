// Finite, single-writer background enrichment. Only registered HTTPS pages can be requested.
import { readFile, mkdir, rename, writeFile } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import https from 'node:https';
import { DatabaseSync } from 'node:sqlite';
import { resolve,join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { DSS_POLICY, DSS_SCOPE } from '@wolfari/dss-core';
import { parseAccessHours } from './dss-hours.mjs';
import { datedExceptions, officialParserVersion } from './dss-official-hours.mjs';

const hash = value => createHash('sha256').update(value).digest('hex');
const days = {Monday:'Mo',Tuesday:'Tu',Wednesday:'We',Thursday:'Th',Friday:'Fr',Saturday:'Sa',Sunday:'Su'};
const asList = value => Array.isArray(value)?value:[value];
export function extractOfficialHours(html, operator) {
  const normalized = s => String(s??'').normalize('NFC').trim().toLocaleLowerCase('vi');
  const wanted = new Set(operator.entity_names.map(normalized));
  const hits=[];
  let invalid=false;
  function examine(entity) {
    if (!entity || typeof entity!=='object') return;
    if (Array.isArray(entity)) { entity.forEach(examine); return; }
    if (entity['@graph']) examine(entity['@graph']);
    if (!wanted.has(normalized(entity.name))) return;
    if (!entity.openingHoursSpecification) return;
    const exceptions = datedExceptions(entity.specialOpeningHoursSpecification);
    if (!exceptions) { invalid=true; return; }
    const byDay = new Map();
    for(const s of asList(entity.openingHoursSpecification)){
      if (!s || s.validFrom || s.validThrough || !s.dayOfWeek || !s.opens || !s.closes) {invalid=true;continue;}
      if (!/^\d\d:\d\d$/.test(s.opens)||!/^\d\d:\d\d$/.test(s.closes)){invalid=true;continue;}
      for(const day of asList(s.dayOfWeek)) {
        const d=days[String(day).replace(/^https?:\/\/schema\.org\//,'')];
        if (!d) {invalid=true;continue;}
        const intervals=byDay.get(d)??[];
        intervals.push(s.opens+'-'+s.closes);byDay.set(d,intervals);
      }
    }
    const raw=[...byDay].map(([d,intervals])=>d+' '+intervals.sort().join(',')).join('; ');
    const result=parseAccessHours(raw);
    if(result.status==='SOURCE_SUPPORTED') {
      hits.push({...result,parser_version:officialParserVersion,exceptions,
        raw:JSON.stringify({regular:entity.openingHoursSpecification,special:entity.specialOpeningHoursSpecification??[]})});
    } else invalid=true;
  }
  for (const [,script] of html.matchAll(/<script\b[^>]*\btype\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script\s*>/gi)) {
    try {examine(JSON.parse(script));} catch {invalid=true;}
  }
  if(invalid)return {status:'PARSE_FAILED',value:null};
  if(!hits.length)return {status:'NOT_AVAILABLE',value:null};
  if(new Set(hits.map(x=>JSON.stringify([x.weekly,x.exceptions]))).size>1)return {status:'CONFLICT',value:null};
  return {status:'SOURCE_SUPPORTED',value:hits[0]};
}

function isGlobalIPv4(address){
  const [a,b,c]=address.split('.').map(Number);
  return a>0 && a<224 && ![10,127].includes(a) && !(a===100 && b>=64 && b<=127) &&
    !(a===169 && b===254) && !(a===172 && b>=16 && b<=31) && !(a===192 && (b===168 || b===0 || (b===88 && c===99))) &&
    !(a===198 && (b===18 || b===19 || (b===51 && c===100))) && !(a===203 && b===0 && c===113);
}
async function fetchPage(url, allowed) {
  const target=new URL(url);
  if(!allowed.has(target.href)||target.protocol!=='https:'||target.port||target.username||target.password)throw Error('URL_BLOCKED');
  const answers=await lookup(target.hostname,{family:4,all:true});
  if(!answers.length||answers.some(x=>!isGlobalIPv4(x.address)))throw Error('ADDRESS_BLOCKED');
  return new Promise((ok,fail)=>{
    const request=https.get(target,{autoSelectFamily:false,family:4,agent:false,
      lookup:(_name,_options,cb)=>cb(null,answers[0].address,4),
      headers:{'User-Agent':'Wolfari-DSS/1.0 (limited public source refresh)','Accept':'text/html'},
      signal:AbortSignal.timeout(10000)},response=>{
      const status=response.statusCode;
      if(status!==200){response.resume();ok({status,retryAfter:response.headers['retry-after']});return;}
      if(!/text\/html/i.test(response.headers['content-type']??'')){response.resume();ok({status,blocked:'CONTENT_TYPE'});return;}
      const parts=[];let bytes=0;
      response.on('error',fail);
      response.on('data',chunk=>{bytes+=chunk.length;if(bytes>1024*1024){response.destroy(Error('SIZE_LIMIT'));return;}parts.push(chunk);});
      response.on('end',()=>ok({status,html:Buffer.concat(parts).toString('utf8')}));
    });
    request.on('error',fail);
  });
}

export async function runJobs(command, out, requestedRevision, { fetchSource = fetchPage, now = Date.now } = {}) {
  if(!out||!['inspect','resume','retry','schedule','status'].includes(command))throw Error('Usage: node scripts/poi/dss-enrichment.mjs inspect|resume|retry|schedule|status <output-dir> [refresh-revision]');
  const input=await readFile(join(import.meta.dirname,'dss-sources.json'),'utf8');
  const registry=JSON.parse(input);
  const rev=requestedRevision??(registry.version+'-'+officialParserVersion);
  const jobs=registry.operators.map(o=>({...o,field:'access_hours'}));
  for(const region of DSS_SCOPE)for(const url of registry.portals[region])jobs.push({region,url,wolfari_key:null,field:'portal_access'});
  const allowed=new Set(jobs.map(j=>j.url));
  const dir=resolve(out);await mkdir(dir,{recursive:true});
  const db=new DatabaseSync(join(dir,'jobs.sqlite'));
  db.exec('PRAGMA journal_mode=WAL;PRAGMA busy_timeout=1000; CREATE TABLE IF NOT EXISTS job (k TEXT PRIMARY KEY, revision TEXT NOT NULL, state TEXT NOT NULL, attempts INTEGER NOT NULL, next_try INTEGER NOT NULL, result TEXT);');
  const scheduled = command === 'schedule' || command === 'status';
  const prior = db.prepare(`SELECT * FROM job WHERE json_extract(result, '$.schedule_key')=? ORDER BY rowid DESC LIMIT 1`);
  const latest = [];
  const save=db.prepare('INSERT INTO job VALUES(?,?,?,?,?,?) ON CONFLICT(k) DO UPDATE SET state=excluded.state, attempts=excluded.attempts,next_try=excluded.next_try,result=excluded.result');
  for (const job of jobs) {
    const scheduleKey = hash(JSON.stringify([job,rev,hash(input)]));
    let key = scheduleKey;
    if(command==='retry' && !db.prepare('SELECT 1 FROM job WHERE k=?').get(key))continue;
    if(command==='inspect')continue;
    db.exec('BEGIN IMMEDIATE');
    try {
      let generation = rev;
      if (scheduled) {
        const previous = prior.get(scheduleKey);
        const last = previous && JSON.parse(previous.result);
        const interval = last?.status === 'SOURCE_SUPPORTED' ? DSS_POLICY.hoursRefreshMs : 7 * 86400000;
        const due = !previous || (previous.state === 'DONE' && now() >= Date.parse(last.attempted_at) + interval)
          || (previous.state === 'RETRY' && now() >= previous.next_try);
        if (command === 'status' || !due) {
          if (previous) latest.push(previous);
          db.exec('COMMIT');
          continue;
        }
        generation = previous?.state === 'RETRY' ? previous.revision : rev + '/' + new Date(now()).toISOString();
        key = hash(JSON.stringify([scheduleKey,generation]));
      }
      const old=db.prepare('SELECT * FROM job WHERE k=?').get(key);
      if(old && (old.state==='DONE'||old.state==='BLOCKED'||old.next_try>now()||old.attempts> DSS_POLICY.enrichmentRetries)) {db.exec('COMMIT');continue;}
      const attempts=(old?.attempts??0)+1;
      let result={...job,revision:generation,...(scheduled ? { schedule_key:scheduleKey } : {}),attempted_at:new Date(now()).toISOString(),status:'NOT_FETCHED',fetched_at:null,value:null};
      let state='DONE';let wait=0;
      const start=Date.now();
      try {
        const r=await fetchSource(job.url,allowed);
        if(r.status===200 && r.html) {
          result={...result,...(job.field==='portal_access'?{status:'SOURCE_REACHED'}:extractOfficialHours(r.html,job)),fetched_at:new Date(now()).toISOString(),response_sha256:hash(r.html)};
        } else {
          result.reason=r.blocked??'HTTP_'+r.status;
          state=([408,429].includes(r.status)||r.status>=500)?'RETRY':'BLOCKED';
          if(r.retryAfter){const seconds=Number(r.retryAfter);wait=Number.isFinite(seconds)?Math.max(0,seconds*1000):Math.max(0,Date.parse(r.retryAfter)-Date.now())||0;}
        }
      } catch(e) {result.reason=String(e.code??e.message).slice(0,60);state=['URL_BLOCKED','ADDRESS_BLOCKED','SIZE_LIMIT'].includes(result.reason)?'BLOCKED':'RETRY';}
      if(state==='RETRY' && attempts>DSS_POLICY.enrichmentRetries)state='BLOCKED';
      const nextTry=state==='RETRY'?now()+Math.max(wait,2**attempts*1000+Math.random()*1000):0;
      save.run(key,generation,state,attempts,Math.ceil(nextTry),JSON.stringify(result));
      // The transaction is the exclusive acquisition lease. OS process death releases it.
      await sleep(Math.max(0,DSS_POLICY.perHostIntervalMs-(Date.now()-start)));
      if (scheduled) latest.push(db.prepare('SELECT * FROM job WHERE k=?').get(key));
      db.exec('COMMIT');
    } catch(e){db.exec('ROLLBACK');throw e;}
  }
  const rows=(scheduled ? latest : db.prepare('SELECT * FROM job WHERE revision=? ORDER BY k').all(rev)).map(r=>({...r,result:JSON.parse(r.result)}));
  db.close();
  const prefix = scheduled ? 'official-schedule-' : 'official-';
  const serialized = JSON.stringify(rows, null, 2);
  const filename = join(dir, prefix + (scheduled ? hash(serialized) : hash(rev)).slice(0,12) + '.json');
  if (command !== 'status') {
    const temp = filename + '.' + randomUUID() + '.partial';
    await writeFile(temp, serialized);
    await rename(temp, filename);
  }
  return { filename, rows };

}
if (process.argv[1] && import.meta.url===pathToFileURL(resolve(process.argv[1])).href) {
  const { filename, rows } = await runJobs(...process.argv.slice(2));
  console.log(JSON.stringify({ artifact:filename, jobs:rows.map(r=>[r.result.region,r.result.field,r.state,r.result.status,r.next_try,r.attempts]) }));
}
