#!/usr/bin/env node
// One reproducible job for the December six-region report. The existing province CLI remains separate.
import { mkdir, open, readFile, unlink } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { randomUUID } from 'node:crypto';
import { root } from '../../config.mjs';
import { prepare, verifyInput, osmTags } from './local-scope.mjs';
import { execute, stage, switchLocal, verifyBatch } from './local-batch.mjs';
import { discover, readJson, saveJson } from './discover.mjs';
import { contextIndex } from './geo-context.mjs';
import { runEntities } from './entities.mjs';
import { runCategories } from './categories.mjs';
import { rank } from './rank.mjs';
import { importExclusions, review } from './review.mjs';
import { smoke } from './local-smoke.mjs';

import { importCurated } from './curated.mjs';
import { extend } from './extend.mjs';
import { titleIndex } from './title-index.mjs';
const jobs = [
  'hunt',
  'extend',
  'import',
  'prepare',
  'sources',
  'discover',
  'select',
  'review',
  'exclude',
  'stage',
  'verify',
  'activate',
  'rollback',
  'smoke',
  'smoke-inactive',
  'all',
];
const batchId = /^dss6-[a-z0-9-]{3,23}$/;
export function parameters(args) {
  const { positionals, values } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      batch: { type: 'string' },
      file: { type: 'string' },
      reuse: { type: 'string' },
      'geo-date': { type: 'string', default: '20261201' },
      alternatives: { type: 'string', default: '1' },
      'all-geo': { type: 'boolean', default: false },
    },
  });
  if (
    positionals.length !== 1 ||
    !jobs.includes(positionals[0]) ||
    (positionals[0] === 'extend' && !values.reuse) ||
    ['exclude', 'import', 'extend', 'hunt'].includes(positionals[0]) !== Boolean(values.file) ||
    !batchId.test(values.batch ?? '') ||
    (values.reuse !== undefined &&
      (!batchId.test(values.reuse) ||
        values.reuse === values.batch ||
        !['prepare', 'all', 'extend'].includes(positionals[0]))) ||
    !/^\d{8}$/.test(values['geo-date']) ||
    !/^[123]$/.test(values.alternatives)
  )
    throw Error(
      'node scripts/poi/images/dss6.mjs <' +
        jobs.join('|') +
        '> --batch dss6-<id> [--geo-date YYYYMMDD] [--alternatives 1|2|3] [--all-geo] [--file <input>] [--reuse dss6-<id>]',
    );
  return {
    job: positionals[0],
    batch: values.batch,
    file: values.file,
    reuse: values.reuse,
    date: values['geo-date'],
    alternatives: Number(values.alternatives),
    allGeo: values['all-geo'],
  };
}

async function carryReview(dir, source) {
  const from = resolve(dirname(dir), source);
  const { run } = await verifyInput(dir);
  const { run: prior } = await verifyInput(from);
  if (run.input_sha256 !== prior.input_sha256 || run.snapshot_id !== prior.snapshot_id)
    throw Error('Cannot reuse another catalogue');
  const files = ['exclude.json', 'golden/matches.json', 'geo/supplement.json'];
  const planned = [];
  for (const file of files) {
    const entries = await readJson(from, file, []);
    const current = await readJson(dir, file, null);
    if (current && JSON.stringify(entries) !== JSON.stringify(current))
      throw Error('Existing review differs at ' + file);
    if (entries.length && !current) planned.push([file, entries]);
  }
  for (const [file, entries] of planned) {
    await mkdir(dirname(resolve(dir, file)), { recursive: true });
    await saveJson(dir, file, entries);
  }
  console.log('Reused local decisions from', source, 'for the same catalogue');
}

async function collect(dir, date, allGeo) {
  const { run } = await verifyInput(dir);
  await osmTags(dir);
  await runEntities(dir);
  await execute('geo-index.mjs', [
    '--input',
    resolve(dir, 'pois.json'),
    '--out',
    resolve(dir, 'geo'),
    '--date',
    date,
  ]);
  const geo = await readJson(dir, 'geo/progress.json');
  if (!geo.complete || !geo.fingerprint.startsWith(run.input_sha256 + ':'))
    throw Error('Incomplete geographic index');
  await contextIndex(dir);
  if (allGeo) await contextIndex(dir, { extended: true });
  await discover(dir, { categories: false });
  await execute('viwiki.mjs', [dir, ...(allGeo ? ['--all-geo'] : [])]);
  await runCategories(dir);
}

export async function main(args) {
  const { job, batch, date, alternatives, allGeo, file, reuse } = parameters(args);
  const dir = resolve(root, '.local/poi/images', batch);
  await mkdir(dir, { recursive: true });
  if (
    ['sources', 'discover', 'select', 'all', 'extend'].includes(job) &&
    !/https?:\/\/|@/.test(process.env.POI_IMAGES_USER_AGENT ?? '')
  )
    throw Error('Set POI_IMAGES_USER_AGENT with a real project contact URL or email');
  const lock = resolve(dir, 'job.lock');
  const token = randomUUID();
  const owner = { pid: process.pid, token, job, batch, started: new Date().toISOString() };
  const handle = await open(lock, 'wx');
  try {
    await handle.writeFile(JSON.stringify(owner));
  } finally {
    await handle.close();
  }
  const steps = {
    prepare: async () => {
      await prepare(dir);
      if (reuse) await carryReview(dir, reuse);
    },
    sources: () => collect(dir, date, allGeo),
    discover: () => discover(dir),
    select: () => rank(dir, { alternatives }),
    review: () => review(dir),
    hunt: () => titleIndex(dir, file),
    extend: () => extend(dir, reuse, file),
    import: () => importCurated(dir, file),
    exclude: () => importExclusions(dir, file),
    stage: () => stage(dir, batch),
    verify: () => verifyBatch(dir),
    activate: () => switchLocal(dir),
    rollback: () => switchLocal(dir, true),
    smoke: () => smoke(dir),
    'smoke-inactive': () => smoke(dir, { inactive: true }),
  };
  try {
    const sequence =
      job === 'all' ? ['prepare', 'sources', 'discover', 'select', 'review', 'stage'] : [job];
    for (const step of sequence) {
      if (step !== 'prepare') await verifyInput(dir);
      console.log('==', step);
      await saveJson(dir, 'job.json', {
        ...owner,
        step,
        status: 'RUNNING',
        at: new Date().toISOString(),
      });
      try {
        await steps[step]();
      } catch (error) {
        await saveJson(dir, 'job.json', {
          ...owner,
          step,
          status: 'FAILED',
          code: error.code ?? 'CHECK_STEP_LOG',
          at: new Date().toISOString(),
        });
        throw error;
      }
      await saveJson(dir, 'job.json', {
        ...owner,
        step,
        status: 'DONE',
        at: new Date().toISOString(),
      });
    }
  } finally {
    if (JSON.parse(await readFile(lock, 'utf8')).token === token) await unlink(lock);
  }
}

if (import.meta.main) {
  try {
    await main(process.argv.slice(2));
  } catch (error) {
    console.error(
      error?.code ?? String(error?.message).replace(/postgres(?:ql)?:\/\/\S+/gi, '[redacted]'),
    );
    process.exitCode = 1;
  }
}
