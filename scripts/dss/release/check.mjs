import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFile, readdir, realpath } from 'node:fs/promises';
import { relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url));
export const gates = {
  DATA: ['source-accounting', 'strict-gate', 'outside-preservation'],
  ENGINE: ['independent-check'],
  TX: ['postgres-apply'],
  RUNTIME: ['six-region-acceptance'],
  LOAD: ['solver-capacity', 'catalog-capacity', 'validation-paging'],
  OPS: ['degradation', 'job-resume', 'activation-rollback', 'operations-runbook'],
  RELEASE: ['foundation', 'ci', 'artifact-recovery'],
};

const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
function requireValue(condition, message) {
  if (!condition) throw new Error(message);
}

async function evidencePath(project, name) {
  requireValue(typeof name === 'string' && name.length > 0, 'Missing evidence path');
  const path = await realpath(resolve(project, name));
  const rel = relative(await realpath(project), path);
  requireValue(
    rel && !rel.startsWith('..' + sep) && rel !== '..' && !rel.includes(':'),
    'Evidence outside checkout',
  );
  return path;
}

function git(project, args) {
  return execFileSync('git', args, { cwd: project, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
}

function includeSource(name) {
  return (
    !name.startsWith('docs/implementation/travel-dss/state/') &&
    !name.startsWith('docs/implementation/travel-dss/evidence/')
  );
}

export async function fingerprint(project) {
  const names = git(project, ['ls-files', '-co', '--exclude-standard', '-z'])
    .split('\0')
    .filter(Boolean);
  const sources = [...new Set(names.filter(includeSource))].sort();
  return hashFiles(project, sources);
}

async function hashFiles(project, names) {
  const hash = createHash('sha256');
  for (const name of names) {
    hash.update(name + '\0');
    hash.update(
      createHash('sha256')
        .update(await readFile(resolve(project, name)))
        .digest(),
    );
  }
  return { sha256: hash.digest('hex'), count: names.length };
}

export async function distribution(project) {
  const files = [];
  async function collect(dir) {
    for (const entry of await readdir(resolve(project, dir), { withFileTypes: true })) {
      const path = dir + '/' + entry.name;
      if (entry.isDirectory()) await collect(path);
      else if (entry.isFile()) files.push(path);
    }
  }
  for (const top of ['apps', 'packages']) {
    for (const entry of await readdir(resolve(project, top), { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      try {
        await collect(top + '/' + entry.name + '/dist');
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
    }
  }
  requireValue(files.length > 0, 'Missing compiled distribution');
  return hashFiles(project, files.sort());
}

const regions = ['01', '22', '31', '46', '48', '79'];
export function verifyRegions(rows) {
  requireValue(
    Array.isArray(rows) && rows.length === regions.length,
    'Expected six acceptance rows',
  );
  const codes = rows.map((row) => row.code).sort();
  requireValue(JSON.stringify(codes) === JSON.stringify(regions), 'Region coverage mismatch');
  for (const row of rows) {
    requireValue(
      row.status === 'PASS' &&
        Array.isArray(row.locations) &&
        row.locations.every(
          (item) => typeof item.canonical === 'string' && item.canonical.length > 0,
        ) &&
        new Set(row.locations.map((item) => item.canonical)).size >= 2 &&
        row.route_source === 'OSRM_SELF_HOST' &&
        Number.isInteger(row.used_legs) &&
        row.used_legs >= 1 &&
        Number.isInteger(row.requested) &&
        row.requested >= 2 &&
        Number.isInteger(row.scheduled) &&
        row.scheduled >= 2 &&
        Number.isInteger(row.unplaced) &&
        row.unplaced >= 0 &&
        row.requested === row.scheduled + row.unplaced &&
        row.independent_check === 'PASS' &&
        row.applyStatus === 'APPLIED' &&
        /^[0-9a-f]{64}$/.test(row.readbackHash),
      'Incomplete live acceptance for ' + row.code,
    );
  }
}

export async function verifyRelease(manifest, project = root) {
  const commit = manifest.candidate;
  requireValue(/^[a-f0-9]{40}$/.test(commit), 'Missing candidate Git SHA');
  git(project, ['merge-base', '--is-ancestor', commit, 'HEAD']);
  const changed = git(project, ['diff', '--name-only', '-z', commit, 'HEAD'])
    .split('\0')
    .filter(Boolean);
  requireValue(
    changed.every((name) => !includeSource(name)),
    'Candidate implementation changed',
  );
  requireValue(
    git(project, [
      'status',
      '--porcelain',
      '--untracked-files=all',
      '--',
      '.',
      ':(exclude)docs/implementation/travel-dss/state/**',
      ':(exclude)docs/implementation/travel-dss/evidence/**',
    ]).trim() === '',
    'Uncommitted release inputs',
  );
  const source = await fingerprint(project);
  const dist = await distribution(project);
  requireValue(
    source.sha256 === manifest.source_sha256 && dist.sha256 === manifest.dist_sha256,
    'Source or dist mismatch',
  );
  const checkedFile = async (entry) => {
    const bytes = await readFile(await evidencePath(project, entry.path));
    requireValue(digest(bytes) === entry.sha256, 'Evidence hash mismatch for ' + entry.path);
    return bytes;
  };
  for (const pin of ['data_manifest', 'graph_manifest', 'config', 'migration_manifest'])
    await checkedFile(manifest.inputs[pin]);
  for (const [gate, names] of Object.entries(gates)) {
    const record = manifest.gates?.[gate];
    requireValue(record?.status === 'PASS', 'G3-' + gate + ' requires PASS');
    for (const name of names) {
      const receipt = JSON.parse(await checkedFile(record.checks[name]));
      requireValue(
        receipt.check === name &&
          receipt.status === 'PASS' &&
          receipt.exit === 0 &&
          typeof receipt.command === 'string' &&
          receipt.command.trim().length > 0 &&
          typeof receipt.target === 'string' &&
          receipt.target.trim().length > 0 &&
          Number.isFinite(Date.parse(receipt.start)) &&
          Date.parse(receipt.end) >= Date.parse(receipt.start) &&
          receipt.source_before === source.sha256 &&
          receipt.source_after === source.sha256 &&
          receipt.dist_before === dist.sha256 &&
          receipt.dist_after === dist.sha256 &&
          receipt.data_manifest === manifest.inputs.data_manifest.sha256 &&
          receipt.graph_manifest === manifest.inputs.graph_manifest.sha256,
        'Unverified receipt ' + name,
      );
      const proof = await checkedFile(receipt.artifact);
      if (name === 'six-region-acceptance') verifyRegions(JSON.parse(proof).regions);
    }
  }
  requireValue(
    (await fingerprint(project)).sha256 === source.sha256 &&
      (await distribution(project)).sha256 === dist.sha256,
    'Inputs changed during verification',
  );
  return { status: 'PASS', candidate: commit, source, dist, gates: Object.keys(gates) };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const args = process.argv.slice(2);
    if (args.length === 1 && args[0] === '--help') {
      console.log('node scripts/dss/release/check.mjs --manifest <release.json>  (read-only)');
    } else {
      requireValue(
        args.length === 2 && args[0] === '--manifest',
        'Expected --manifest <release.json>',
      );
      const file = await evidencePath(root, args[1]);
      console.log(JSON.stringify(await verifyRelease(JSON.parse(await readFile(file, 'utf8')))));
    }
  } catch (error) {
    console.error('DSS release check failed:', error.message);
    process.exitCode = 1;
  }
}
