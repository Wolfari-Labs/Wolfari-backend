import test from 'node:test';
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { mkdtemp } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { DSS_POLICY } from '@wolfari/dss-core';

const child = fileURLToPath(new URL('./enrichment-child.mjs', import.meta.url));
async function run(dir, command, clock, scenario) {
  const worker = fork(child, [dir, command, String(clock), scenario], { stdio:['ignore','ignore','inherit','ipc'] });
  const calls = [];
  let rows;
  worker.on('message', data => {
    if (data.done) rows = data.rows;
    else {
      calls.push(data.url);
      if (scenario === 'interrupt' && data.calls === 2) worker.kill('SIGKILL');
    }
  });
  const status = await new Promise((ok, fail) => {
    worker.once('error', fail);
    worker.once('exit', (code,signal) => ok({code,signal}));
  });
  if (scenario === 'interrupt') assert.ok(status.signal || status.code !== 0);
  else { assert.equal(status.code,0); assert.ok(rows); }
  return {calls,rows};
}

test('killed enrichment worker resumes remaining jobs; 7/30-day refresh, finite retries and retained good evidence', {timeout:150000}, async () => {
  const dir = await mkdtemp(join(tmpdir(),'wolfari-dss-resume-'));
  const day = 86400000;
  const clock = Date.parse('2026-01-01T00:00:00Z');
  const interrupted = await run(dir,'schedule',clock,'interrupt');
  assert.equal(interrupted.calls.length,2);
  const db = new DatabaseSync(join(dir,'jobs.sqlite'));
  try {
    const completed = db.prepare('SELECT * FROM job').all();
    assert.equal(completed.length,1);
    assert.equal(completed[0].state,'DONE');
    const recovered = await run(dir,'schedule',clock,'ok');
    assert.equal(recovered.calls.includes(interrupted.calls[0]),false);
    assert.ok(recovered.calls.includes(interrupted.calls[1]));
    assert.equal(new Set(recovered.calls).size,recovered.calls.length);
    assert.equal(recovered.rows.length, recovered.calls.length+1);
    assert.equal((await run(dir,'schedule',clock,'ok')).calls.length,0);
    const operator = recovered.rows.find(row=>row.result.status==='SOURCE_SUPPORTED');
    assert.ok(operator);
    const seven = await run(dir,'schedule',clock+7*day,'ok');
    assert.equal(seven.calls.includes(operator.result.url),false);
    assert.equal(seven.calls.length,recovered.rows.length-1);
    const after = clock+DSS_POLICY.hoursRefreshMs;
    const failure = await run(dir,'schedule',after,'unavailable');
    const failed = failure.rows.find(row=>row.result.url===operator.result.url);
    assert.equal(failed.result.fetched_at,null);
    assert.equal(failed.state,'RETRY');
    assert.equal((await run(dir,'schedule',after,'ok')).calls.length,0);
    let last = failure;
    for (let i=0;i<DSS_POLICY.enrichmentRetries;i++) {
      const retryAt = Math.max(...last.rows.map(row=>row.next));
      last = await run(dir,'schedule',retryAt,'unavailable');
    }
    assert.ok(last.rows.every(row=>row.state==='BLOCKED' && row.attempts===1+DSS_POLICY.enrichmentRetries));
    assert.equal((await run(dir,'schedule',after+60*day,'ok')).calls.length,0);
    const saved = JSON.parse(db.prepare('SELECT result FROM job WHERE k=?').get(operator.key).result);
    assert.deepEqual(saved,operator.result);
    console.info(JSON.stringify({fixture:'TEST_FIXTURE',directory:dir,completed_before_kill:1,resumed:recovered.calls.length,
      registered:recovered.rows.length, retry_attempts:last.rows[0].attempts,retained_evidence_fetched_at:saved.fetched_at}));
  } finally { db.close(); }
});
