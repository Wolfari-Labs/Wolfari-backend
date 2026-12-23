import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { compareSources } from './ci-p1-contract.mjs';
import { docsOnly, peerRef } from './ci-p1.mjs';

test('default to main or accept one full SHA from a standalone PR line', () => {
  for (const peer of ['Backend', 'Web']) {
    const key = 'Wolfari-' + peer + '-SHA';
    const sha = '1a'.repeat(20);
    assert.equal(peerRef(null, peer), 'main');
    assert.equal(peerRef('A PR without any pin', peer), 'main');
    assert.equal(peerRef('Title\r\n' + key + ': ' + sha.toUpperCase() + '\r\n', peer), sha);
    for (const bad of [
      'HEAD',
      '',
      '0'.repeat(40),
      'a'.repeat(39),
      sha + 'x',
      sha + '; command',
      sha + '\n' + key + ': ' + sha,
    ])
      assert.throws(() => peerRef(key + ': ' + bad, peer), /full commit SHA/);
  }
});

test('docs hint excludes code, API contracts and mixed or unknown changes', () => {
  assert.equal(docsOnly(['README.md', 'docs/readme/assets/hero.gif']), true);
  assert.equal(docsOnly([]), false);
  for (const other of [
    'docs/api/trip.openapi.yaml',
    'src/lib/config.ts',
    'apps/x/migrations/V027.sql',
    '.github/workflows/ci.yml',
  ])
    assert.equal(docsOnly(['README.md', other]), false);
});

test('check LF-normalized OpenAPI hashes, source paths and removed modules', () => {
  const specs = [{ file: 'trip.openapi.yaml', text: 'a\r\nb' }];
  const entry = {
    source: 'Wolfari-backend/docs/api/trip.openapi.yaml',
    sha256: createHash('sha256').update('a\nb').digest('hex'),
  };
  compareSources(specs, { trip: entry });
  // The console's contract belongs to web-admin, so the user web never lists it.
  compareSources([...specs, { file: 'admin.openapi.json', text: '{}' }], { trip: entry });
  assert.throws(() => compareSources([], {}));
  assert.throws(() => compareSources(specs, { trip: entry, removed: {} }));
  assert.throws(() => compareSources(specs, { trip: { ...entry, source: 'other' } }));
  assert.throws(() => compareSources(specs, { trip: { ...entry, sha256: 'wrong' } }));
});

test('the required Backend gate depends on every other job', () => {
  const ci = readFileSync(
    new URL('../.github/workflows/contracts.yml', import.meta.url),
    'utf8',
  ).replaceAll('\r\n', '\n');
  const jobs = ci.split('\njobs:\n')[1];
  const all = Array.from(jobs.matchAll(/^  ([a-z0-9-]+):$/gm), (m) => m[1]).filter(
    (name) => name !== 'backend-gate',
  );
  const gate = jobs.split('  backend-gate:\n')[1];
  const needs = Array.from(gate.matchAll(/^      - ([a-z0-9-]+)$/gm), (m) => m[1]);
  assert.ok(all.length >= 14);
  assert.deepEqual(needs.sort(), all.sort());
  assert.match(gate, /name: Backend CI gate/);
  assert.match(gate, /if: always\(\)/);
  const source = gate
    .split("python3 - <<'PY'\n")[1]
    .split('\n          PY')[0]
    .replace(/^          /gm, '');
  function run(event, overrides = {}) {
    const results = Object.fromEntries(all.map((key) => [key, { result: 'success' }]));
    if (event === 'push') results['paired-preflight'].result = 'skipped';
    const proc = spawnSync(
      process.platform === 'win32' ? 'python' : 'python3',
      ['-I', '-c', source],
      {
        env: {
          ...process.env,
          RESULTS: JSON.stringify({ ...results, ...overrides }),
          GITHUB_EVENT_NAME: event,
          GITHUB_STEP_SUMMARY: process.platform === 'win32' ? 'NUL' : '/dev/null',
        },
        encoding: 'utf8',
      },
    );
    if (proc.error) throw proc.error;
    if (proc.status !== 0) assert.match(proc.stderr, /Review failed or incomplete checks/);
    return proc.status;
  }
  assert.equal(run('push'), 0);
  assert.equal(run('pull_request'), 0);
  assert.equal(run('pull_request', { contracts: undefined }), 1);
  for (const result of ['cancelled', 'failure', 'skipped']) {
    assert.equal(run('pull_request', { 'paired-preflight': { result } }), 1);
    assert.equal(run('push', { contracts: { result } }), 1);
  }
});
