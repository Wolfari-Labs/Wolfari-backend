import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { distribution, fingerprint, gates, verifyRelease } from './check.mjs';

const sha = (data) => createHash('sha256').update(data).digest('hex');
test('release verification checks every gate, immutable evidence, stable source and six real-route rows', async (t) => {
  const project = await mkdtemp(join(tmpdir(), 'dss-release-test-'));
  t.after(() => rm(project, { recursive: true, force: true }));
  const evidence = 'docs/implementation/travel-dss/evidence/';
  await mkdir(join(project, evidence), { recursive: true });
  await mkdir(join(project, 'apps/travel/dist'), { recursive: true });
  await mkdir(join(project, 'packages'));
  const git = (...args) =>
    execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@invalid', ...args], {
      cwd: project,
      encoding: 'utf8',
    }).trim();
  git('init', '--quiet');
  await writeFile(join(project, '.gitignore'), 'dist/\n');
  await writeFile(join(project, 'apps/travel/dist/main.js'), 'test executable');
  await writeFile(join(project, 'package.json'), '{}');
  git('add', '.');
  git('commit', '--quiet', '-m', 'fixture');
  async function artifact(name, value) {
    const path = evidence + name;
    const bytes = JSON.stringify(value);
    await writeFile(join(project, path), bytes);
    return { path, sha256: sha(bytes) };
  }
  const pin = await artifact('fixture.json', { fixture: true });
  const source = (await fingerprint(project)).sha256;
  const dist = (await distribution(project)).sha256;
  const manifest = {
    candidate: git('rev-parse', 'HEAD'),
    source_sha256: source,
    dist_sha256: dist,
    inputs: { data_manifest: pin, graph_manifest: pin, config: pin, migration_manifest: pin },
    gates: {},
  };
  const regions = ['01', '22', '31', '46', '48', '79'].map((region) => ({
    code: region,
    status: 'PASS',
    locations: [{ canonical: 'first' }, { canonical: 'second' }],
    route_source: 'OSRM_SELF_HOST',
    used_legs: 1,
    requested: 2,
    scheduled: 2,
    unplaced: 0,
    independent_check: 'PASS',
    applyStatus: 'APPLIED',
    readbackHash: pin.sha256,
  }));
  const live = await artifact('regions.json', { regions });
  for (const [gate, checks] of Object.entries(gates)) {
    const record = { status: 'PASS', checks: {} };
    for (const check of checks) {
      record.checks[check] = await artifact(check + '.json', {
        check,
        status: 'PASS',
        exit: 0,
        command: 'fixture',
        target: 'test',
        start: '2026-01-01T00:00:00Z',
        end: '2026-01-01T00:00:01Z',
        source_before: source,
        source_after: source,
        dist_before: dist,
        dist_after: dist,
        data_manifest: pin.sha256,
        graph_manifest: pin.sha256,
        artifact: check === 'six-region-acceptance' ? live : pin,
      });
    }
    manifest.gates[gate] = record;
  }
  assert.equal((await verifyRelease(manifest, project)).status, 'PASS');
  manifest.gates.OPS.status = 'NOT_RUN';
  await assert.rejects(verifyRelease(manifest, project), /G3-OPS/);
  manifest.gates.OPS.status = 'PASS';
  const liveEntry = manifest.gates.RUNTIME.checks['six-region-acceptance'];
  const liveReceipt = JSON.parse(await readFile(join(project, liveEntry.path), 'utf8'));
  regions[5].used_legs = 0;
  liveReceipt.artifact = await artifact('regions.json', { regions });
  manifest.gates.RUNTIME.checks['six-region-acceptance'] = await artifact(
    'six-region-acceptance.json',
    liveReceipt,
  );
  await assert.rejects(verifyRelease(manifest, project), /Incomplete live acceptance for 79/);
  await writeFile(join(project, 'apps/travel/dist/main.js'), 'replaced');
  await assert.rejects(verifyRelease(manifest, project), /dist mismatch/);
});
