import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import pg from 'pg';
import { connectDatabase, history, migrate, migrationFiles, safeError } from '../../migrations.mjs';

const exec=promisify(execFile);
const command=process.argv[2];
if (command==='--help') {
  console.log('node scripts/dss/resilience/rehearse.mjs --isolated [local PostgreSQL image digest]');
  process.exit(0);
}
assert.equal(command,'--isolated','An explicit --isolated test target is required');
const image=process.argv[3] ?? 'sha256:b0f9560a2de083e2cc7382e75f808c7381a32852a7ec49117deedb300e552b24';
assert.match(image,/^sha256:[0-9a-f]{64}$/);
const id='wolfari-dss-rehearsal-'+randomBytes(8).toString('hex');
const password=randomBytes(32).toString('hex');
const docker=async args=>(await exec('docker',args,{windowsHide:true,env:{...process.env,POSTGRES_PASSWORD:password}})).stdout.trim();
const started=new Date().toISOString();
console.log(JSON.stringify({operation:'rehearsal',before:'new ephemeral PostgreSQL',namespace:id,image,started}));
let container;
try {
  container=await docker(['run','--pull','never','-d','--rm','--label','wolfari.rehearsal='+id,'--name',id,
    '-p','127.0.0.1::5432','--tmpfs','/var/lib/postgresql/data:rw','-e','POSTGRES_PASSWORD',image]);
  assert.match(container,/^[0-9a-f]{64}$/);
  const published=await docker(['port',container,'5432/tcp']);
  const port=Number(/^127\.0\.0\.1:(\d+)$/.exec(published)?.[1]);
  assert.ok(port>0);
  const admin=new pg.Client({host:'127.0.0.1',port,user:'postgres',database:'postgres',password,connectionTimeoutMillis:4000});
  // Wait inside this newly created container; never probe or modify an existing cluster.
  for (let tries=0; ; tries++) {
    try {
      if ((await docker(['exec',container,'pg_isready','-h','127.0.0.1','-U','postgres'])).includes('accepting connections')) break;
    } catch { /* initializing */ }
    if (tries>=90) throw Error('REHEARSAL_START_TIMEOUT');
    await delay(500);
  }
  await admin.connect();
  const urls={};
  try {
    for (const service of ['travel','trip']) {
      await admin.query('CREATE ROLE '+service+"_app LOGIN PASSWORD '"+password+"'");
      await admin.query('CREATE DATABASE '+service+'_db OWNER '+service+'_app');
      await admin.query('ALTER DATABASE '+service+"_db SET wolfari.rehearsal TO '"+id+"'");
      urls[service]='postgresql://'+service+'_app:'+password+'@127.0.0.1:'+port+'/'+service+'_db';
    }
  } finally { await admin.end(); }
  for (const service of ['travel','trip']) {
    const files=await migrationFiles(service);
    const old=files.slice(0,-1);
    assert.deepEqual(await migrate(service,urls[service],old),old.map(f=>f.version));
    const v=await migrate(service,urls[service],files);
    const client=await connectDatabase(service,urls[service]);
    try {
      assert.equal((await client.query("SELECT current_setting('wolfari.rehearsal') id")).rows[0].id,id);
      const receipts=(await client.query('SELECT * FROM schema_migrations ORDER BY version')).rows;
      assert.deepEqual(await migrate(service,urls[service],files),v);
      assert.deepEqual((await client.query('SELECT * FROM schema_migrations ORDER BY version')).rows,receipts);
      console.log(JSON.stringify({service,previous:old.at(-1).version,final:(await history(client,files)).at(-1),replayed:v.length}));
    } finally { await client.end(); }
  }
  const child=spawn(process.execPath,['--test','scripts/dss/verification/composite.test.mjs'],{
    windowsHide:true,stdio:'inherit',env:{...process.env,TRAVEL_DATABASE_URL:urls.travel,DSS_REHEARSAL_ID:id}
  });
  assert.equal(await new Promise((res,rej)=>{child.once('error',rej);child.once('exit',res);}),0);
} catch (error) {
  console.error(safeError(error)); process.exitCode=1;
} finally {
  if (container) {
    const label=await docker(['inspect','--format','{{index .Config.Labels "wolfari.rehearsal"}}',container]);
    assert.equal(label,id);
    await docker(['stop','--time','5',container]);
  }
  console.log(JSON.stringify({namespace:id,stopped:!!container,ended:new Date().toISOString()}));
}
