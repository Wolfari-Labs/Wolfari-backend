import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  sessionBinding,
  backendRepo,
  webRepo,
  workflow,
  validateCandidate,
  receiptFor,
  checkEnvironment,
  checkCI,
  findCandidate,
  releaseRun,
  recheckCandidate,
  retrying,
  ReleaseError,
} from './release-candidate.mjs';
import { checkRequest, selectPair, checkPromotion, requireApproved } from './paired-release.mjs';

const backend = 'a'.repeat(40),
  web = 'b'.repeat(40),
  other = 'c'.repeat(40),
  session = 'd'.repeat(32);
const base = {
  GITHUB_REPOSITORY: backendRepo,
  GITHUB_REF: 'refs/heads/main',
  GITHUB_SHA: backend,
  GITHUB_EVENT_NAME: 'push',
  GITHUB_RUN_ATTEMPT: '1',
  GITHUB_RUN_ID: '22',
};
const promote = {
  ...base,
  GITHUB_EVENT_NAME: 'workflow_dispatch',
  DEPLOY: 'true',
  ENABLED: 'true',
  CANDIDATE_RUN_ID: '21',
  CANDIDATE_ARTIFACT_ID: '32',
  DEPLOY_SESSION: sessionBinding({
    session,
    actor: 1,
    number: 5,
    runId: '21',
    artifactId: '32',
    backend,
  }),
  SESSION: session,
};
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
function run(repo, name, workflowId, id, head) {
  const repository = { id: repo === backendRepo ? 11 : 12, full_name: repo };
  return {
    id,
    repository,
    head_repository: { ...repository },
    workflow_id: workflowId,
    path: '.github/workflows/' + name,
    head_sha: head,
    head_branch: 'main',
    status: 'completed',
    conclusion: 'success',
    run_attempt: 1,
    event: 'push',
    run_started_at: '2026-01-01T00:00:00Z',
  };
}

// Real ZIP, gzip, tar, content hashes and manifest. No fixture code is executed from the archive.
const fixtureScript = String.raw`
import hashlib, io, json, sys, tarfile, zipfile
meta, mode = json.loads(sys.stdin.read())
files = ['Wolfari-web-new/dist/index.html', 'Wolfari-backend/pnpm-lock.yaml',
    'Wolfari-backend/scripts/cli-entrypoint.mjs', 'Wolfari-backend/scripts/trial-health.mjs',
    'Wolfari-backend/scripts/trial.mjs', 'Wolfari-backend/scripts/check-release-native.mjs',
    'Wolfari-backend/apps/test/migrations/V001.sql']
files.extend('Wolfari-backend/apps/' + app + '/dist/main.js' for app in
    'api-gateway automation-service export-worker finance-service identity-service travel-intelligence-service trip-workspace-service'.split())
files.extend('Wolfari-backend/packages/' + package + '/dist/index.js' for package in
    'common contracts database dss-core'.split())
if mode == 'path': files.append('Wolfari-backend/../unsafe')
manifest = dict(kind='paired-prebuilt-v2', platform='linux/amd64',
    repositories={'Wolfari-backend':meta['backend'], 'Wolfari-web-new':meta['web']},
    files={name:hashlib.sha256(b'data').hexdigest() for name in files})
if mode == 'platform': manifest['platform'] = 'linux/arm64'
if mode == 'manifest': manifest['repositories']['Wolfari-web-new'] = 'e'*40
if mode == 'content': manifest['files'][files[0]] = '0'*64
stream = io.BytesIO()
with tarfile.open(mode='w:gz',fileobj=stream) as tar:
    for name in files + ['release-manifest.json']:
        data = json.dumps(manifest).encode() if name == 'release-manifest.json' else b'data'
        item = tarfile.TarInfo(name)
        item.size = len(data)
        tar.addfile(item, io.BytesIO(data))
data = stream.getvalue()
meta['size'] = len(data)
meta['digest'] = hashlib.sha256(data).hexdigest() if mode != 'tar' else '0'*64
if mode == 'attempt': meta['attempt'] += 1
if mode == 'run': meta['runId'] = '20'
if mode == 'repo': meta['repository'] = 'fork/Wolfari-backend'
output = io.BytesIO()
with zipfile.ZipFile(output, 'w') as z:
    z.writestr('release.tar.gz', data)
    if mode != 'legacy': z.writestr('candidate.json', json.dumps(meta))
    if mode == 'extra': z.writestr('../escape', 'bad')
sys.stdout.buffer.write(output.getvalue())
`;
function fixture(mode = '') {
  const candidate = run(backendRepo, workflow, 7, 21, backend);
  candidate.display_title = 'Package ' + backend;
  const deployment = {
    ...candidate,
    id: 22,
    event: 'workflow_dispatch',
    run_number: 5,
    actor: { id: 1, type: 'User' },
    triggering_actor: { id: 1, type: 'User' },
    display_title: 'Promote ' + session + ' / 21 / 32',
  };
  const beCI = run(backendRepo, 'contracts.yml', 8, 23, backend);
  const feCI = run(webRepo, 'ci.yml', 9, 24, web);
  const bytes = execFileSync(
    process.platform === 'win32' ? 'python' : 'python3',
    ['-I', '-c', fixtureScript],
    { input: JSON.stringify([receiptFor(candidate, web, 1, '', hash('fixture-client')), mode]) },
  );
  const artifact = {
    id: 32,
    name: 'paired-amd64',
    size_in_bytes: bytes.length,
    digest: 'sha256:' + hash(bytes),
    expired: false,
    expires_at: '2099-01-01T00:00:00Z',
    created_at: '2026-01-01T00:01:00Z',
    workflow_run: {
      id: 21,
      repository_id: 11,
      head_repository_id: 11,
      head_branch: 'main',
      head_sha: backend,
    },
  };
  const list = { total_count: 1, artifacts: [artifact] };
  const env = {
    name: 'production',
    deployment_branch_policy: { custom_branch_policies: true },
    protection_rules: [{ type: 'required_reviewers', reviewers: [{ reviewer: { id: 5 } }] }],
  };
  const policies = { total_count: 1, branch_policies: [{ type: 'branch', name: 'main' }] };
  const heads = { [backendRepo]: backend, [webRepo]: web };
  const api = (path) => {
    for (const r of [candidate, beCI, feCI]) {
      const repo = r.repository.full_name;
      if (path === 'repos/' + repo + '/commits/main') return { sha: heads[repo] };
    }
    const root = 'repos/' + backendRepo + '/';
    if (path === root + 'environments/production') return env;
    if (path === root + 'environments/production/deployment-branch-policies') return policies;
    if (path === root + 'actions/runs/21') return candidate;
    if (path === root + 'actions/runs/22') return deployment;
    if (
      path === root + 'actions/runs/21/artifacts?per_page=100' ||
      path === root + 'actions/artifacts?name=paired-amd64&per_page=100&page=1'
    )
      return list;
    for (const [repo, id, name, r] of [
      [backendRepo, 7, workflow, candidate],
      [backendRepo, 8, 'contracts.yml', beCI],
      [webRepo, 9, 'ci.yml', feCI],
    ]) {
      if (path === 'repos/' + repo + '/actions/workflows/' + name)
        return { id, path: '.github/workflows/' + name, state: 'active' };
      if (
        path.startsWith(
          'repos/' + repo + '/actions/workflows/' + id + '/runs?branch=main&event=push&head_sha=',
        ) &&
        /[a-f0-9]{40}&per_page=1$/.test(path)
      )
        return { workflow_runs: [r] };
    }
    throw new Error('Unexpected API request ' + path);
  };
  const download = async (path, file) => {
    assert.equal(path, 'repos/' + backendRepo + '/actions/artifacts/32/zip');
    await writeFile(file, bytes);
  };
  return { candidate, deployment, beCI, feCI, artifact, list, env, policies, heads, api, download };
}

async function validate(t, f, extra = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'paired-test-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return validateCandidate({
    runId: '21',
    artifactId: '32',
    directory,
    api: f.api,
    download: f.download,
    ...extra,
  });
}

test('normal package verifies GitHub ZIP, tar and inventory and exposes migration fingerprint', async (t) => {
  const result = await validate(t, fixture());
  assert.equal(result.backend, backend);
  assert.equal(result.web, web);
  assert.equal(result.digest, hash(await readFile(result.archive)));
  assert.notEqual(result.digest, result.artifactDigest);
  assert.deepEqual(result.schema, [
    ['Wolfari-backend/apps/test/migrations/V001.sql', hash('data')],
  ]);
  assert.equal(result.backendCI, 'https://github.com/' + backendRepo + '/actions/runs/23');
});

test('Backend-only, Web-only and simultaneous changes pin both heads and reject stale hints', async () => {
  const f = fixture();
  assert.equal((await selectPair(base, f.api)).web, web);
  f.heads[webRepo] = f.feCI.head_sha = other;
  const dispatch = { ...base, GITHUB_EVENT_NAME: 'workflow_dispatch', WEB_HINT: other };
  assert.equal((await selectPair(dispatch, f.api)).backend, backend);
  await assert.rejects(selectPair({ ...dispatch, WEB_HINT: web }, f.api), /Stale/);
  f.heads[backendRepo] = f.beCI.head_sha = web;
  await assert.rejects(selectPair(dispatch, f.api), /Stale/);
  assert.equal((await selectPair({ ...dispatch, GITHUB_SHA: web }, f.api)).web, other);
  f.feCI.status = 'in_progress';
  await assert.rejects(selectPair({ ...dispatch, GITHUB_SHA: web }, f.api), /pending/);
  assert.equal((await selectPair({ ...base, GITHUB_SHA: web }, f.api)).webCI.status, 'pending');
});

test('wrong, pending, failed, fork or PR CI never qualifies', async () => {
  const f = fixture();
  for (const wrong of [
    { event: 'pull_request' },
    { status: 'queued' },
    { conclusion: 'failure' },
    { conclusion: 'cancelled' },
    { head_branch: 'feature' },
    { head_sha: other },
    { head_repository: { full_name: 'fork/Web' } },
    { workflow_id: 42 },
    { path: '.github/workflows/other.yml' },
  ]) {
    const original = { ...f.feCI };
    Object.assign(f.feCI, wrong);
    await assert.rejects(checkCI(webRepo, web, f.api), /Wrong|CI/);
    Object.assign(f.feCI, original);
  }
});

test('invalid release source run, workflow, status and attempt fail closed', async (t) => {
  const f = fixture();
  for (const wrong of [
    { id: 99 },
    { display_title: 'Promote previous run' },
    { path: 'malicious' },
    { workflow_id: 44 },
    { event: 'pull_request' },
    { head_repository: { id: 11, full_name: 'fork/Backend' } },
    { head_branch: 'pr' },
    { head_sha: other },
    { status: 'in_progress' },
    { conclusion: 'failure' },
    { run_attempt: 0 },
    { run_attempt: 2 },
  ]) {
    const original = { ...f.candidate };
    Object.assign(f.candidate, wrong);
    await assert.rejects(validate(t, f), /Wrong|Candidate|mismatch/);
    Object.assign(f.candidate, original);
  }
  await assert.rejects(releaseRun('7;bad', backend, f.api), /Invalid run/);
});

test('missing, ambiguous, mixed, expired and substituted artifacts fail closed', async (t) => {
  const f = fixture();
  for (const wrong of [
    { id: 58 },
    { name: 'other' },
    { expired: true },
    { expires_at: '2020-01-01T00:00:00Z' },
    { created_at: '2020-01-01T00:00:00Z' },
    { digest: 'sha256:' + '0'.repeat(64) },
    { workflow_run: { ...f.artifact.workflow_run, id: 20 } },
    { workflow_run: { ...f.artifact.workflow_run, head_repository_id: 12 } },
  ]) {
    const original = { ...f.artifact };
    Object.assign(f.artifact, wrong);
    await assert.rejects(validate(t, f), /Artifact|Expired/);
    Object.assign(f.artifact, original);
  }
  for (const total of [0, 2]) {
    f.list.total_count = total;
    await assert.rejects(validate(t, f), /ambiguous/);
  }
});

for (const mode of [
  'tar',
  'content',
  'manifest',
  'platform',
  'path',
  'extra',
  'legacy',
  'attempt',
  'run',
  'repo',
]) {
  test('rejects forged package ' + mode, async (t) => {
    await assert.rejects(validate(t, fixture(mode)), /Artifact/);
  });
}

test('a valid existing package suppresses a duplicate, never another pair or expired artifact', async () => {
  const f = fixture();
  assert.equal((await findCandidate(backend, web, '45', f.api, f.download)).artifactId, '32');
  assert.equal(await findCandidate(backend, other, '45', f.api, f.download), undefined);
  f.artifact.expired = true;
  assert.equal(await findCandidate(backend, web, '45', f.api, f.download), undefined);
  const legacy = fixture('legacy');
  assert.equal(await findCandidate(backend, web, '45', legacy.api, legacy.download), undefined);
});

test('post-review revalidation detects new commits, CI reruns and ZIP replacement', async (t) => {
  const f = fixture();
  const result = await validate(t, f);
  for (const repo of [backendRepo, webRepo]) {
    const saved = f.heads[repo];
    f.heads[repo] = other;
    await assert.rejects(recheckCandidate(result, f.api), /Main changed/);
    f.heads[repo] = saved;
  }
  f.beCI.status = 'queued';
  await assert.rejects(recheckCandidate(result, f.api), /pending/);
  f.beCI.status = 'completed';
  f.artifact.digest = 'sha256:' + '0'.repeat(64);
  await assert.rejects(recheckCandidate(result, f.api), /changed/);
  const approved = {
    ...promote,
    APPROVED_WEB: web,
    APPROVED_ATTEMPT: '1',
    APPROVED_ZIP: result.artifactDigest,
    APPROVED_TAR: result.digest,
  };
  requireApproved(result, approved);
  for (const field of ['APPROVED_WEB', 'APPROVED_ATTEMPT', 'APPROVED_TAR', 'APPROVED_ZIP']) {
    assert.throws(() => requireApproved(result, { ...approved, [field]: 'changed' }), /changed/);
  }
});

test('no deployment from push, non-main, disabled, bot, stale session, partial IDs or rerun', async () => {
  const f = fixture();
  await checkPromotion(promote, f.api);
  for (const wrong of [
    { GITHUB_EVENT_NAME: 'push' },
    { GITHUB_REF: 'refs/heads/test' },
    { GITHUB_REPOSITORY: 'fork/backend' },
    { ENABLED: 'false' },
    { DEPLOY_SESSION: 'x' },
    { GITHUB_RUN_ATTEMPT: '2' },
    { CANDIDATE_ARTIFACT_ID: '' },
    { CANDIDATE_RUN_ID: '123; echo bad' },
    { WEB_HINT: web },
    { REBUILD: 'true' },
  ]) {
    assert.throws(() => checkRequest({ ...promote, ...wrong }));
  }
  f.deployment.run_number++;
  await assert.rejects(checkPromotion(promote, f.api), /human/);
  f.deployment.run_number--;
  f.deployment.actor.id = f.deployment.triggering_actor.id = 10;
  await assert.rejects(checkPromotion(promote, f.api), /human/);
  f.deployment.actor.id = f.deployment.triggering_actor.id = 1;
  f.deployment.actor.type = 'Bot';
  await assert.rejects(checkPromotion(promote, f.api), /human/);
  f.deployment.actor.type = 'User';
  f.deployment.display_title = 'Promote another session';
  await assert.rejects(checkPromotion(promote, f.api), /human/);
});

test('production requires actual reviewer and main branch only', async () => {
  const f = fixture();
  await checkEnvironment(f.api);
  f.policies.branch_policies[0].type = 'tag';
  await assert.rejects(checkEnvironment(f.api), /main only/);
  f.policies.branch_policies[0].type = 'branch';
  f.policies.total_count = 2;
  await assert.rejects(checkEnvironment(f.api), /main only/);
  f.env.protection_rules[0].reviewers = [];
  await assert.rejects(checkEnvironment(f.api), /reviewer/);
});

test('bounded duplicate race handles a completing run and never treats pending as success', async () => {
  const f = fixture();
  f.candidate.status = 'in_progress';
  let retries = 0;
  const wait = async () => {
    retries++;
  };
  await assert.rejects(findCandidate(backend, web, '45', f.api, f.download, wait), /finalizing/);
  assert.equal(retries, 4);
  const done = async () => {
    f.candidate.status = 'completed';
  };
  assert.equal((await findCandidate(backend, web, '45', f.api, f.download, done)).artifactId, '32');
  await assert.rejects(
    findCandidate(backend, web, '45', f.api, async () => {
      throw new Error('offline');
    }),
    /offline/,
  );
});

test(
  'Linux authorize and post-review CLI use real trusted verifier and mocked gh API',
  {
    skip: process.platform !== 'linux' || process.arch !== 'x64',
  },
  async (t) => {
    const f = fixture();
    const directory = await mkdtemp(join(tmpdir(), 'paired-cli-'));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const responses = {};
    const api = (path) => (responses[path] = f.api(path));
    await checkPromotion(promote, api);
    await validate(t, f, { api });
    await f.download(
      'repos/' + backendRepo + '/actions/artifacts/32/zip',
      join(directory, 'payload.zip'),
    );
    const save = () => writeFile(join(directory, 'responses.json'), JSON.stringify(responses));
    await save();
    await writeFile(
      join(directory, 'gh'),
      [
        '#!/usr/bin/env python3',
        'import json, sys, pathlib',
        'folder = pathlib.Path(__file__).parent',
        'assert sys.argv[1:4] == ["api","--hostname","github.com"]',
        'path = sys.argv[4]',
        'if path == "repos/Wolfari-Labs/Wolfari-backend/actions/artifacts/32/zip":',
        '    sys.stdout.buffer.write((folder / "payload.zip").read_bytes())',
        'else:',
        '    print(json.dumps(json.loads((folder / "responses.json").read_bytes())[path]))',
      ].join('\n'),
      { mode: 0o700 },
    );
    const env = {
      ...promote,
      PUBLIC_WEB_CLIENT: 'fixture-client',
      RUNNER_TEMP: directory,
      PATH: directory + ':' + process.env.PATH,
      GITHUB_OUTPUT: join(directory, 'output'),
      GITHUB_STEP_SUMMARY: join(directory, 'summary'),
    };
    const run = (command) =>
      execFileSync(process.execPath, ['scripts/paired-release.mjs', command], {
        env,
        stdio: 'pipe',
        timeout: 30000,
      });
    run('authorize');
    const outputs = Object.fromEntries(
      (await readFile(env.GITHUB_OUTPUT, 'utf8'))
        .trim()
        .split('\n')
        .map((line) => line.split('=')),
    );
    assert.equal(outputs.web, web);
    assert.equal(outputs.digest, hash(await readFile(outputs.archive)));
    assert.equal(outputs.artifactDigest, f.artifact.digest.slice(7));
    Object.assign(env, {
      APPROVED_WEB: outputs.web,
      APPROVED_ZIP: outputs.artifactDigest,
      APPROVED_ATTEMPT: outputs.attempt,
      APPROVED_TAR: outputs.digest,
    });
    run('deploy');
    responses['repos/' + webRepo + '/commits/main'] = { sha: other };
    await save();
    assert.throws(() => run('deploy'), /Main changed/);
    assert.match(await readFile(env.GITHUB_STEP_SUMMARY, 'utf8'), /deploy failed/);
  },
);

test('a read just after upload is retried, but rejected data and a lasting outage still fail', async () => {
  const unavailable = () =>
    new ReleaseError('GitHub API unavailable. Check access, rate limits and run or artifact ID.');
  let calls = 0;
  const late = async (path) => {
    if (++calls < 3) throw unavailable();
    return { path };
  };
  assert.deepEqual(await retrying(late, [0, 0, 0])('artifact'), { path: 'artifact' });
  assert.equal(calls, 3);

  calls = 0;
  const down = async () => {
    calls++;
    throw unavailable();
  };
  await assert.rejects(retrying(down, [0, 0])('artifact'), /GitHub API unavailable/);
  assert.equal(calls, 3);

  calls = 0;
  const invalid = async () => {
    calls++;
    throw new ReleaseError('Invalid GitHub API response');
  };
  await assert.rejects(retrying(invalid, [0, 0])('artifact'), /Invalid GitHub API response/);
  assert.equal(calls, 1);
});
