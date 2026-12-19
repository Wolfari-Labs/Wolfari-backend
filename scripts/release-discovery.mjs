// Read-only discovery. Promotion, authentication and ownership remain in release-ops.
import { withPackageDirectory } from './release-local.mjs';
import { setTimeout as sleep } from 'node:timers/promises';
import {
  backendRepo,
  webRepo,
  workflow,
  artifactName,
  mainSha,
  checkCI,
  github,
  inspectPackage,
  requireCheck as check,
  ReleaseError,
} from './release-candidate.mjs';
import { readOps } from './release-admin.mjs';
import { idleWindow, auditCurrent } from './release-ops.mjs';
export { readOps };

const actions = 'repos/' + backendRepo + '/actions/';
const validId = (x) => Number.isSafeInteger(x) && x > 0;
const sha = (x) => typeof x === 'string' && /^[a-f0-9]{40}$/.test(x);

export function activeReceipt(response) {
  const failure = 'VPS release unknown. Check wolfari version and doctor.';
  let data;
  try {
    data = JSON.parse(response.stdout);
  } catch {
    throw new ReleaseError(failure);
  }
  const row = data?.results?.[0];
  check(
    response.status === 0 &&
      data?.ok === true &&
      data.results?.length === 1 &&
      row?.check === 'version' &&
      row.ok === true &&
      row.pairMatch === true &&
      row.processesMatched === 7 &&
      sha(row.backend) &&
      sha(row.web) &&
      typeof row.prepared === 'string' &&
      /^[a-f0-9]{64}$/.test(row.prepared) &&
      row.release ===
        '/srv/wolfari/releases/' + row.backend.slice(0, 12) + '-' + row.web.slice(0, 12),
    failure,
  );
  return { backend: row.backend, web: row.web, digest: row.prepared };
}

async function inspect(runId, artifactId, backend, api) {
  return withPackageDirectory((directory) =>
    inspectPackage({ runId, artifactId, backend, directory, api }),
  );
}

// Scan the original artifacts, not the title of a newer no-op "Already packaged" run.
// A truncated search cannot establish uniqueness. Never fall back to the latest ZIP.
export async function selectArtifact(backend, web, api = github, verify = inspect) {
  const matches = new Map();
  const seen = new Set();
  let inspected = 0,
    expired = false;
  for (let page = 1; page <= 10; page++) {
    const result = await api(
      actions + 'artifacts?name=' + artifactName + '&per_page=100&page=' + page,
    );
    check(
      Number.isSafeInteger(result.total_count) && Array.isArray(result.artifacts),
      'Invalid artifact list.',
    );
    for (const a of result.artifacts) {
      const run = a.workflow_run;
      check(validId(a.id) && !seen.has(a.id), 'Artifact listing changed. Restart plan.');
      seen.add(a.id);
      if (
        a.name !== artifactName ||
        run?.head_sha !== backend ||
        run.head_branch !== 'main' ||
        !validId(run.id) ||
        !validId(run.repository_id) ||
        run.head_repository_id !== run.repository_id
      )
        continue;
      if (a.expired === true) {
        expired = true;
        continue;
      }
      check(
        ++inspected <= 12,
        'Too many matching Backend packages. Review the candidate IDs manually.',
      );
      const c = await verify(String(run.id), String(a.id), backend, api);
      check(
        c.backend === backend && c.artifactId === String(a.id) && c.runId === String(run.id),
        'Package origin changed.',
      );
      if (c.web === web) matches.set(c.runId, c);
    }
    if (seen.size === result.total_count) {
      if (matches.size > 1)
        throw new ReleaseError(
          'Ambiguous packages for this pair: ' +
            [...matches.keys()].join(', ') +
            '. Review before proceeding.',
        );
      return { candidate: [...matches.values()][0], expired };
    }
    check(
      result.artifacts.length === 100 && seen.size < result.total_count,
      'Incomplete artifact listing. Restart plan.',
    );
  }
  throw new ReleaseError('Incomplete package history. Review candidates in Actions.');
}

async function running(backend, api) {
  // Wait for active package runs even if a preceding Web SHA produced a green package.
  const path =
    actions + 'workflows/' + workflow + '/runs?branch=main&head_sha=' + backend + '&per_page=100';
  for (let page = 1; page <= 10; page++) {
    const { workflow_runs: runs, total_count: count } = await api(path + '&page=' + page);
    check(Array.isArray(runs) && Number.isSafeInteger(count), 'Incomplete workflow listing.');
    if (
      runs.some(
        (r) =>
          r.status !== 'completed' &&
          r.head_sha === backend &&
          r.head_branch === 'main' &&
          ['push', 'workflow_dispatch'].includes(r.event),
      )
    )
      return true;
    if ((page - 1) * 100 + runs.length === count) return false;
    check(runs.length === 100, 'Workflow listing changed. Restart plan.');
  }
  throw new ReleaseError('Incomplete workflow history. Check Actions.');
}

const live = {
  api: github,
  readOps,
  auditCurrent,
  idleWindow,
  selectArtifact,
  mainSha,
  checkCI,
  running,
  sleep,
  now: Date.now,
};

export async function discoverRelease({ wait = false, log = console.log } = {}, io = live) {
  const { api } = io;
  const user = await api('user');
  check(validId(user.id) && user.type === 'User', 'Sign in to GitHub with an operator account.');
  io.idleWindow(api);
  const active = activeReceipt(await io.readOps(['version', '--json']));
  log(
    'Operator authenticated. Active ' +
      active.backend +
      ' / ' +
      active.web +
      ' tar=' +
      active.digest,
  );
  const end = io.now() + 15 * 60_000;
  let interval = 15_000;
  let missingPair;
  let misses = 0;
  for (;;) {
    const backend = await io.mainSha(backendRepo, api),
      web = await io.mainSha(webRepo, api);
    const pair = { backend, web };
    const b = await io.checkCI(backendRepo, backend, api, true);
    const w = await io.checkCI(webRepo, web, api, true);
    log('Backend main ' + backend + ' CI ' + b.status + '; Web main ' + web + ' CI ' + w.status);
    const ci = [b.status, w.status];
    if (ci.includes('failed')) return { ...pair, status: 'FAILED' };
    if (ci.every((status) => status === 'success')) {
      if (active.backend === backend && active.web === web) {
        await io.auditCurrent(active, log);
        io.idleWindow(api);
        check(
          (await io.mainSha(backendRepo, api)) === backend &&
            (await io.mainSha(webRepo, api)) === web,
          'Main changed during audit. Start a new plan.',
        );
        return { ...pair, status: 'UP_TO_DATE' };
      }
      if (!(await io.running(backend, api))) {
        const { candidate, expired } = await io.selectArtifact(backend, web, api);
        if (candidate) {
          check(
            (await io.mainSha(backendRepo, api)) === backend &&
              (await io.mainSha(webRepo, api)) === web,
            'Main changed during discovery. Start a new plan.',
          );
          return { ...pair, status: 'READY', candidate };
        }
        // A green Web push can precede its workflow_run dispatch. Allow a
        // bounded hand-off, without re-reading the VPS or creating a package.
        if (missingPair !== backend + web) {
          missingPair = backend + web;
          misses = 0;
        }
        if (wait && ++misses <= 2 && io.now() + interval <= end) {
          log('PENDING: waiting for the Web trigger or GitHub artifact listing.');
          await io.sleep(interval);
          interval = Math.min(interval * 2, 60_000);
          continue;
        }
        log(
          expired
            ? 'No valid package for this pair. An expired artifact exists.'
            : 'No verified package for this pair. Check Web dispatch and package runs.',
        );
        return { ...pair, status: 'MISSING' };
      }
    }
    log('PENDING: waiting for push CI or the current package.');
    if (!wait || io.now() + interval > end) return { ...pair, status: 'PENDING' };
    await io.sleep(interval);
    interval = Math.min(interval * 2, 60_000);
  }
}
