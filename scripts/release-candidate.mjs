// This module must run from the reviewed checkout, never from the candidate archive.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, createReadStream, openSync } from 'node:fs';
import { lstat, mkdtemp, rm } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const backendRepo = 'Wolfari-Labs/Wolfari-backend';
export const webRepo = 'Wolfari-Labs/Wolfari-web-new';
export const workflow = 'paired-release.yml';
export const artifactName = 'paired-amd64';
const prefix = 'repos/' + backendRepo + '/actions/';
const sha = /^[0-9a-f]{40}$/;
const digest = /^[0-9a-f]{64}$/;
const apiUnavailable = 'GitHub API unavailable. Check access, rate limits and run or artifact ID.';
const decimal = /^[1-9]\d{0,15}$/;
const validId = (value) => decimal.test(String(value)) && Number.isSafeInteger(Number(value));
const runURL = (repo, id) => 'https://github.com/' + repo + '/actions/runs/' + id;

// Reserve exactly one workflow sequence number before the dispatch reveals the nonce.
export function sessionBinding({ session, actor, number, runId, artifactId, backend }) {
  requireCheck(
    [actor, number, runId, artifactId].every(validId) &&
      sha.test(backend) &&
      /^[a-f0-9]{32}$/.test(session),
    'Approval: invalid dispatch binding',
  );
  return createHash('sha256')
    .update([session, actor, number, runId, artifactId, backend].join(':'))
    .digest('hex');
}

export class ReleaseError extends Error {}

export function requireCheck(ok, reason) {
  if (!ok) throw new ReleaseError(reason);
}

function gh(path, output) {
  try {
    return execFileSync('gh', ['api', '--hostname', 'github.com', path], {
      timeout: output === undefined ? 30_000 : 300_000,
      stdio: ['ignore', output ?? 'pipe', 'ignore'],
      windowsHide: true,
      maxBuffer: 16 * 1024 * 1024,
    });
  } catch {
    throw new ReleaseError(apiUnavailable);
  }
}
export function github(path) {
  const response = gh(path);
  try {
    return JSON.parse(response);
  } catch {
    throw new ReleaseError('Invalid GitHub API response');
  }
}

// GitHub can answer 404 for a moment after it accepts an upload. Retry only a failed read;
// every check on the returned data still fails at once.
export function retrying(api = github, waits = [2_000, 4_000, 8_000, 16_000]) {
  return async (path) => {
    for (const wait of waits) {
      try {
        return await api(path);
      } catch (error) {
        if (!(error instanceof ReleaseError) || error.message !== apiUnavailable) throw error;
        await delay(wait);
      }
    }
    return api(path);
  };
}

function downloadZip(path, file) {
  const fd = openSync(file, 'wx', 0o600);
  try {
    gh(path, fd);
  } finally {
    closeSync(fd);
  }
}

export async function hashFile(file) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

export async function mainSha(repo, api = github) {
  const head = (await api('repos/' + repo + '/commits/main')).sha;
  requireCheck(typeof head === 'string' && sha.test(head), 'Invalid main SHA');
  return head;
}

async function workflowId(repo, name, api) {
  const info = await api('repos/' + repo + '/actions/workflows/' + name);
  requireCheck(
    validId(info.id) && info.path === '.github/workflows/' + name && info.state === 'active',
    'Untrusted or disabled workflow: ' + name,
  );
  return info.id;
}

function source(run, repo, name, id, head) {
  requireCheck(
    validId(run.id) &&
      run.workflow_id === id &&
      run.path === '.github/workflows/' + name &&
      run.repository?.full_name === repo &&
      run.head_repository?.full_name === repo &&
      validId(run.repository.id) &&
      run.repository.id === run.head_repository.id &&
      run.head_branch === 'main' &&
      run.head_sha === head &&
      sha.test(head),
    'Wrong repository, branch, workflow or SHA: ' + name,
  );
}

export async function checkCI(repo, head, api = github, allowPending = false) {
  const name = repo === backendRepo ? 'contracts.yml' : 'ci.yml';
  const id = await workflowId(repo, name, api);
  const { workflow_runs: runs } = await api(
    'repos/' +
      repo +
      '/actions/workflows/' +
      id +
      '/runs?branch=main&event=push&head_sha=' +
      head +
      '&per_page=1',
  );
  const run = runs[0];
  if (run) {
    source(run, repo, name, id, head);
    requireCheck(run.event === 'push', 'CI must be a main push: ' + name);
  }
  const status = !run
    ? 'missing'
    : run.status !== 'completed'
      ? 'pending'
      : run.conclusion === 'success'
        ? 'success'
        : 'failed';
  requireCheck(
    allowPending || status === 'success',
    'CI ' + status + ': ' + name + '. Require successful main push.',
  );
  return {
    status,
    url: run ? runURL(repo, run.id) : 'https://github.com/' + repo + '/actions/workflows/' + name,
  };
}

export async function checkEnvironment(api = github) {
  const path = 'repos/' + backendRepo + '/environments/production';
  const env = await api(path);
  requireCheck(
    env.name === 'production' &&
      env.protection_rules?.some(
        (rule) =>
          rule.type === 'required_reviewers' &&
          rule.reviewers?.some((r) => validId(r.reviewer?.id)),
      ),
    'Approval: require production reviewers',
  );
  const policy = await api(path + '/deployment-branch-policies');
  const branches = policy.branch_policies;
  requireCheck(
    env.deployment_branch_policy?.custom_branch_policies === true &&
      policy.total_count === 1 &&
      branches?.length === 1 &&
      branches[0].type === 'branch' &&
      branches[0].name === 'main',
    'Approval: restrict production to main only',
  );
}

export async function releaseRun(runId, head, api = github) {
  requireCheck(validId(runId), 'Invalid run ID');
  const id = await workflowId(backendRepo, workflow, api);
  const run = await api(prefix + 'runs/' + runId);
  source(run, backendRepo, workflow, id, head);
  requireCheck(
    String(run.id) === String(runId) &&
      ['push', 'workflow_dispatch'].includes(run.event) &&
      Number.isSafeInteger(run.run_attempt) &&
      run.run_attempt > 0,
    'Wrong release run, event or attempt',
  );
  return run;
}

async function artifactFor(run, artifactId, api) {
  requireCheck(
    run.display_title === 'Package ' + run.head_sha,
    'Wrong run type. Select a package run, not a deployment.',
  );
  const list = await api(prefix + 'runs/' + run.id + '/artifacts?per_page=100');
  requireCheck(
    list.total_count === 1 && list.artifacts?.length === 1,
    'Missing or ambiguous candidate. Dispatch a new package with deploy=false.',
  );
  const [a] = list.artifacts;
  const link = a.workflow_run;
  requireCheck(
    a.name === artifactName &&
      validId(a.id) &&
      (artifactId === undefined || String(a.id) === String(artifactId)) &&
      link?.id === run.id &&
      link.head_sha === run.head_sha &&
      link.head_branch === 'main' &&
      link.head_repository_id === run.repository.id &&
      link.repository_id === run.repository.id &&
      Number.isSafeInteger(a.size_in_bytes) &&
      a.size_in_bytes > 0 &&
      a.size_in_bytes <= 1025 * 1024 ** 2 &&
      /^sha256:[0-9a-f]{64}$/.test(a.digest) &&
      Date.parse(a.created_at) >= Date.parse(run.run_started_at),
    'Artifact ID, provenance, attempt or ZIP digest mismatch',
  );
  requireCheck(
    a.expired === false && Date.parse(a.expires_at) > Date.now(),
    'Expired candidate. Dispatch a new package with deploy=false.',
  );
  return a;
}

function inspect(zip, archive) {
  try {
    return JSON.parse(
      execFileSync(
        process.platform === 'win32' ? 'python' : 'python3',
        ['-I', fileURLToPath(new URL('./inspect-candidate.py', import.meta.url)), zip, archive],
        { timeout: 180_000, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] },
      ),
    );
  } catch {
    throw new ReleaseError(
      'Artifact: ZIP, tar checksum or manifest verification failed. Require Python 3.11+.',
    );
  }
}

export function clientFingerprint(value) {
  requireCheck(
    typeof value === 'string' && value.trim().length > 0,
    'Missing public Web client setting',
  );
  return createHash('sha256').update(value).digest('hex');
}

export function receiptFor(run, web, size, hash, client) {
  return {
    repository: backendRepo,
    workflow: run.path,
    workflowId: run.workflow_id,
    runId: String(run.id),
    attempt: run.run_attempt,
    event: run.event,
    backend: run.head_sha,
    webRepository: webRepo,
    web,
    platform: 'linux/amd64',
    file: 'release.tar.gz',
    size,
    digest: hash,
    client,
  };
}

async function readCandidate(run, artifact, directory, download) {
  const zip = join(directory, 'candidate.zip');
  const archive = join(directory, 'release.tar.gz');
  await download(prefix + 'artifacts/' + artifact.id + '/zip', zip);
  const file = await lstat(zip);
  requireCheck(
    file.isFile() &&
      file.size === artifact.size_in_bytes &&
      'sha256:' + (await hashFile(zip)) === artifact.digest,
    'Artifact ZIP size or digest mismatch',
  );
  const { receipt, schema } = inspect(zip, archive);
  const expected = receiptFor(
    run,
    receipt.web,
    (await lstat(archive)).size,
    receipt.digest,
    receipt.client,
  );
  requireCheck(
    typeof receipt.client === 'string' &&
      digest.test(receipt.client) &&
      typeof receipt.web === 'string' &&
      sha.test(receipt.web) &&
      typeof receipt.digest === 'string' &&
      digest.test(receipt.digest) &&
      Object.entries(expected).every(([key, value]) => receipt[key] === value),
    'Artifact receipt mismatch: repository, run, attempt, workflow or pair',
  );
  return {
    ...expected,
    archive,
    schema,
    artifactId: String(artifact.id),
    artifactDigest: artifact.digest.slice(7),
    expiresAt: artifact.expires_at,
    runUrl: runURL(backendRepo, run.id),
  };
}

export async function recheckCandidate(candidate, api = github) {
  const run = await releaseRun(candidate.runId, candidate.backend, api);
  requireCheck(
    run.status === 'completed' &&
      run.conclusion === 'success' &&
      run.run_attempt === candidate.attempt,
    'Candidate run failed, pending or replaced',
  );
  const artifact = await artifactFor(run, candidate.artifactId, api);
  requireCheck(
    artifact.digest === 'sha256:' + candidate.artifactDigest,
    'Artifact changed during approval',
  );
  const backendCI = await checkCI(backendRepo, candidate.backend, api);
  const webCI = await checkCI(webRepo, candidate.web, api);
  requireCheck(
    (await mainSha(backendRepo, api)) === candidate.backend &&
      (await mainSha(webRepo, api)) === candidate.web,
    'Main changed. Select a fresh candidate.',
  );
  return { backendCI: backendCI.url, webCI: webCI.url };
}

// Discovery can encounter several different Web builds for one Backend SHA.
// Verify each archive before trusting its Web identity. Promotion still requires
// the full validateCandidate check (both main heads, CI and environment).
export async function inspectPackage({
  runId,
  artifactId,
  backend,
  directory,
  api = github,
  download = downloadZip,
}) {
  const run = await releaseRun(runId, backend, api);
  requireCheck(
    run.status === 'completed' && run.conclusion === 'success',
    'Package run missing or not successful.',
  );
  const artifact = await artifactFor(run, artifactId, api);
  const candidate = await readCandidate(run, artifact, directory, download);
  delete candidate.archive;
  return candidate;
}

export async function validateCandidate({
  runId,
  artifactId,
  directory,
  api = github,
  download = downloadZip,
  verify,
  environment = true,
}) {
  const head = await mainSha(backendRepo, api);
  const run = await releaseRun(runId, head, api);
  requireCheck(
    run.status === 'completed' && run.conclusion === 'success',
    'Candidate must be successful',
  );
  if (environment) await checkEnvironment(api);
  const artifact = await artifactFor(run, artifactId, api);
  const candidate = await readCandidate(run, artifact, directory, download);
  if (verify) await verify(candidate);
  return { ...candidate, ...(await recheckCandidate(candidate, api)) };
}

// Called under the per-pair Actions concurrency lock. Only a valid previous package
// can suppress this build. A run with no artifact (including promote) cannot win.
export async function findCandidate(
  backend,
  web,
  currentId,
  api = github,
  download = downloadZip,
  wait = delay,
) {
  for (let page = 1; page <= 10; page++) {
    const list = await api(
      prefix + 'artifacts?name=' + artifactName + '&per_page=100&page=' + page,
    );
    for (const a of list.artifacts) {
      const origin = a.workflow_run;
      if (
        a.expired ||
        !origin ||
        origin.head_sha !== backend ||
        String(origin.id) === String(currentId) ||
        origin.head_repository_id !== origin.repository_id ||
        origin.head_branch !== 'main'
      )
        continue;
      const directory = await mkdtemp(join(tmpdir(), 'paired-'));
      try {
        let run = await releaseRun(origin.id, backend, api);
        // Job concurrency can unlock just before its workflow is marked completed.
        for (let retry = 0; run.status !== 'completed' && retry < 4; retry++) {
          await wait(3000);
          run = await releaseRun(origin.id, backend, api);
        }
        requireCheck(
          run.status === 'completed',
          'Candidate still finalizing. Retry after completion.',
        );
        if (run.conclusion !== 'success') continue;
        const artifact = await artifactFor(run, a.id, api);
        const prior = await readCandidate(run, artifact, directory, download);
        if (prior.web === web) return prior;
      } catch (error) {
        // An obsolete or unrelated ZIP cannot suppress a fresh build. Network
        // errors and still-finalizing packages must not be mistaken for misses.
        if (
          !(error instanceof ReleaseError) ||
          !/^(Artifact|Missing |Expired |Wrong )/.test(error.message)
        )
          throw error;
      } finally {
        await rm(directory, { recursive: true, force: true });
      }
    }
    if (list.artifacts.length < 100 || page * 100 >= list.total_count) return;
  }
  throw new ReleaseError('Too many artifacts. Review candidates and request an explicit rebuild.');
}
