import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { checkReleases } from '../../poi/dss-refresh.mjs';
test('weekly release observations retain the previous revision and timestamp on failed discovery', async () => {
  const dir=await mkdtemp(join(tmpdir(),'wolfari-dss-releases-'));
  let clock=Date.parse('2026-01-01T00:00:00Z'),calls=0;
  const options={now:()=>clock,lookup: async name=>{calls++;return name+'-first';}};
  const first=await checkReleases(dir,options);
  assert.equal(calls,2);
  await checkReleases(dir,options);
  assert.equal(calls,2);
  clock+=7*86400000;
  const failures=await checkReleases(dir,{...options,lookup:async()=>{throw Error('HTTP_503');}});
  for (let i=0;i<failures.length;i++) {
    assert.equal(failures[i].revision,first[i].revision);
    assert.equal(failures[i].verified_at,first[i].verified_at);
    assert.equal(failures[i].outcome,'RETRY');
  }
  clock=Math.max(...failures.map(row=>row.next_check));
  const changed=await checkReleases(dir,{...options,lookup:async name=>name+'-second'});
  assert.ok(changed.every(row=>row.outcome==='CHANGED' && row.verified_at===clock));
});
