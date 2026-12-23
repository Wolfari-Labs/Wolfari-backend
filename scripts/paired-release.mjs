import { isEntrypoint } from './cli-entrypoint.mjs';
import { execFileSync } from 'node:child_process';
import { appendFile, lstat, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  clientFingerprint,
  sessionBinding,
  backendRepo,
  webRepo,
  checkCI,
  checkEnvironment,
  findCandidate,
  github,
  hashFile,
  mainSha,
  receiptFor,
  releaseRun,
  requireCheck,
  retrying,
  ReleaseError,
  validateCandidate,
  artifactName,
} from './release-candidate.mjs';

const emit = (key, value) => appendFile(process.env.GITHUB_OUTPUT, key + '=' + value + '\n');
const summary = (text) => appendFile(process.env.GITHUB_STEP_SUMMARY, text + '\n\n');
const sha = /^[0-9a-f]{40}$/;

export function checkRequest(env) {
  requireCheck(
    env.GITHUB_REPOSITORY === backendRepo &&
      env.GITHUB_REF === 'refs/heads/main' &&
      sha.test(env.GITHUB_SHA),
    'Only the trusted Backend main branch can release',
  );
  if (env.DEPLOY === 'true') {
    requireCheck(
      env.GITHUB_EVENT_NAME === 'workflow_dispatch' &&
        env.GITHUB_RUN_ATTEMPT === '1' &&
        !env.WEB_HINT &&
        env.REBUILD !== 'true' &&
        /^[1-9]\d{0,15}$/.test(env.CANDIDATE_RUN_ID) &&
        /^[1-9]\d{0,15}$/.test(env.CANDIDATE_ARTIFACT_ID),
      'Approval: dispatch a new run with explicit candidate run and artifact IDs',
    );
    requireCheck(
      env.ENABLED === 'true' &&
        /^[a-f0-9]{32}$/.test(env.SESSION) &&
        /^[a-f0-9]{64}$/.test(env.DEPLOY_SESSION),
      'Approval: disabled or not owned by this local session',
    );
    return 'promote';
  }
  requireCheck(
    ['push', 'workflow_dispatch'].includes(env.GITHUB_EVENT_NAME) &&
      !env.CANDIDATE_RUN_ID &&
      !env.CANDIDATE_ARTIFACT_ID &&
      !env.SESSION &&
      (!env.WEB_HINT || sha.test(env.WEB_HINT)),
    'Invalid package request',
  );
  return 'package';
}

export async function selectPair(env, api = github) {
  requireCheck(checkRequest(env) === 'package', 'Cannot package during promotion');
  const backend = await mainSha(backendRepo, api);
  const web = await mainSha(webRepo, api);
  requireCheck(
    backend === env.GITHUB_SHA && (!env.WEB_HINT || env.WEB_HINT === web),
    'Stale main SHA. Dispatch the current pair.',
  );
  const webCI = await checkCI(webRepo, web, api, !env.WEB_HINT);
  const backendCI = await checkCI(backendRepo, backend, api, true);
  return { backend, web, backendCI, webCI };
}

async function select(env) {
  const pair = await selectPair(env);
  await emit('web', pair.web);
  await summary(
    '### Candidate selection\n\nBackend ' +
      pair.backend +
      ' [CI ' +
      pair.backendCI.status +
      '](' +
      pair.backendCI.url +
      ')\n\nWeb ' +
      pair.web +
      ' [CI ' +
      pair.webCI.status +
      '](' +
      pair.webCI.url +
      ')\n\nOnly successful push CI for both current main heads permits promotion.',
  );
  try {
    await checkEnvironment();
    await summary('Production reviewer and branch policy readable.');
  } catch {
    await summary(
      'Production preflight BLOCKED. Verify reviewer, main policy and API read permission.',
    );
  }
}

async function deduplicate(env) {
  const { backend, web } = await selectPair(env);
  requireCheck(env.WEB_SHA === web, 'Web main changed while waiting for package lock');
  let prior;
  if (env.REBUILD !== 'true') prior = await findCandidate(backend, web, env.GITHUB_RUN_ID);
  if (prior && prior.client !== clientFingerprint(env.PUBLIC_WEB_CLIENT)) prior = undefined;
  if (prior)
    await summary(
      'Already packaged. Select [candidate ' +
        prior.runId +
        '](' +
        prior.runUrl +
        '), artifact ' +
        prior.artifactId +
        ', expires ' +
        prior.expiresAt +
        '.\n\nTar SHA256 ' +
        prior.digest,
    );
  await emit('build', !prior);
}

async function metadata(env) {
  const run = await releaseRun(env.GITHUB_RUN_ID, env.GITHUB_SHA);
  requireCheck(
    sha.test(env.WEB_SHA) && Number(env.GITHUB_RUN_ATTEMPT) === run.run_attempt,
    'Invalid run attempt or Web SHA',
  );
  const file = await lstat('release.tar.gz');
  requireCheck(
    file.isFile() && (await hashFile('release.tar.gz')) === env.TAR_DIGEST,
    'Archive digest changed after verification',
  );
  await writeFile(
    'candidate.json',
    JSON.stringify(
      receiptFor(
        run,
        env.WEB_SHA,
        file.size,
        env.TAR_DIGEST,
        clientFingerprint(env.PUBLIC_WEB_CLIENT),
      ),
    ),
    { flag: 'wx' },
  );
}

async function record(env) {
  const info = JSON.parse(await readFile('candidate.json', 'utf8'));
  requireCheck(/^[1-9]\d+$/.test(env.ARTIFACT_ID), 'Missing artifact ID');
  const api = retrying(github);
  const artifact = await api('repos/' + backendRepo + '/actions/artifacts/' + env.ARTIFACT_ID);
  requireCheck(
    artifact.name === artifactName &&
      String(artifact.id) === env.ARTIFACT_ID &&
      String(artifact.workflow_run?.id) === env.GITHUB_RUN_ID &&
      artifact.workflow_run.head_sha === env.GITHUB_SHA &&
      artifact.digest === 'sha256:' + env.ZIP_DIGEST.replace(/^sha256:/, '') &&
      !artifact.expired &&
      Date.parse(artifact.expires_at) > Date.now(),
    'GitHub upload receipt mismatch',
  );
  const backendCI = await checkCI(backendRepo, info.backend, api, true);
  const webCI = await checkCI(webRepo, info.web, api, true);
  await summary(
    '### [Candidate run ' +
      info.runId +
      '](https://github.com/' +
      backendRepo +
      '/actions/runs/' +
      info.runId +
      ') · attempt ' +
      info.attempt +
      ' · linux/amd64\n\nBackend ' +
      info.backend +
      ' [CI ' +
      backendCI.status +
      '](' +
      backendCI.url +
      ')\n\nWeb ' +
      info.web +
      ' [CI ' +
      webCI.status +
      '](' +
      webCI.url +
      ')\n\nArtifact ' +
      artifact.id +
      ' expires ' +
      artifact.expires_at +
      '\n\nGitHub ZIP ' +
      artifact.digest +
      '\n\nrelease.tar.gz (' +
      info.size +
      ' bytes) SHA256 ' +
      info.digest,
  );
}

export async function checkPromotion(env, api = github) {
  requireCheck(checkRequest(env) === 'promote', 'Deployment requires explicit dispatch');
  const run = await releaseRun(env.GITHUB_RUN_ID, env.GITHUB_SHA, api);
  requireCheck(
    run.event === 'workflow_dispatch' &&
      run.run_attempt === 1 &&
      run.actor?.type === 'User' &&
      run.triggering_actor?.type === 'User' &&
      run.actor.id === run.triggering_actor.id &&
      sessionBinding({
        session: env.SESSION,
        actor: run.actor.id,
        number: run.run_number,
        runId: env.CANDIDATE_RUN_ID,
        artifactId: env.CANDIDATE_ARTIFACT_ID,
        backend: env.GITHUB_SHA,
      }) === env.DEPLOY_SESSION &&
      run.display_title ===
        'Promote ' + env.SESSION + ' / ' + env.CANDIDATE_RUN_ID + ' / ' + env.CANDIDATE_ARTIFACT_ID,
    'Approval: require the original human dispatch and exact session',
  );
}

export function requireApproved(candidate, env) {
  requireCheck(
    candidate.backend === env.GITHUB_SHA &&
      candidate.web === env.APPROVED_WEB &&
      candidate.digest === env.APPROVED_TAR &&
      candidate.artifactDigest === env.APPROVED_ZIP &&
      String(candidate.attempt) === env.APPROVED_ATTEMPT,
    'Artifact or source changed after approval',
  );
}

async function preflight(env, deploy) {
  await checkPromotion(env);
  const directory = await mkdtemp(join(env.RUNNER_TEMP, 'candidate-'));
  const result = await validateCandidate({
    runId: env.CANDIDATE_RUN_ID,
    artifactId: env.CANDIDATE_ARTIFACT_ID,
    directory,
    verify: (candidate) => {
      requireCheck(candidate.backend === env.GITHUB_SHA, 'Main changed. Re-select a candidate.');
      requireCheck(
        candidate.client === clientFingerprint(env.PUBLIC_WEB_CLIENT),
        'Artifact: public Web client setting changed. Request a new build.',
      );
      if (deploy) requireApproved(candidate, env);
      try {
        execFileSync(
          'python3',
          [
            '-I',
            'deployment/verify-release.py',
            candidate.archive,
            candidate.digest,
            candidate.backend,
            candidate.web,
            join(directory, 'verified'),
            'linux/amd64',
          ],
          { stdio: 'ignore', timeout: 180_000 },
        );
      } catch {
        throw new ReleaseError('Artifact: trusted Linux verifier rejected the archive.');
      }
    },
  });
  await summary(
    '### Verified [candidate ' +
      result.runId +
      '](' +
      result.runUrl +
      ') · attempt ' +
      result.attempt +
      ' · artifact ' +
      result.artifactId +
      ' expires ' +
      result.expiresAt +
      '\n\n[Backend CI](' +
      result.backendCI +
      ') ' +
      result.backend +
      '\n\n[Web CI](' +
      result.webCI +
      ') ' +
      result.web +
      '\n\nGitHub ZIP SHA256 ' +
      result.artifactDigest +
      '\n\nInstaller tar SHA256 ' +
      result.digest,
  );
  for (const key of ['web', 'digest', 'artifactDigest', 'attempt', 'archive'])
    await emit(key, result[key]);
}

async function main(env, command) {
  const operations = {
    select,
    deduplicate,
    metadata,
    record,
    authorize: (env) => preflight(env, false),
    deploy: (env) => preflight(env, true),
  };
  try {
    await operations[command](env);
  } catch (error) {
    // Expose only our fixed diagnostic messages. Never pass through API responses or child stderr.
    const reason =
      error instanceof ReleaseError
        ? error.message
        : 'Check source, workflow permissions and candidate integrity.';
    await summary('**' + command + ' failed.** ' + reason);
    console.error(reason);
    process.exitCode = 1;
  }
}

if (isEntrypoint(import.meta)) await main(process.env, process.argv[2]);
