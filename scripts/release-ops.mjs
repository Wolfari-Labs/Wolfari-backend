// Run only from a reviewed checkout on the administrator's computer.
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  renameSync,
  unlinkSync,
} from 'node:fs';
import { checkLocal, withPackageDirectory } from './release-local.mjs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { setImmediate as yieldEvents, setTimeout as sleep } from 'node:timers/promises';
import { releaseWindow } from './release-admin.mjs';
import { reviewConfig, windowProgram } from './release-config.mjs';
import { isEntrypoint } from './cli-entrypoint.mjs';
import {
  ReleaseError,
  clientFingerprint,
  sessionBinding,
  backendRepo,
  webRepo,
  workflow,
  mainSha,
  checkCI,
  checkEnvironment,
  recheckCandidate,
  validateCandidate,
  github,
  releaseRun,
  requireCheck as check,
} from './release-candidate.mjs';

const repo = 'repos/' + backendRepo;
const actions = repo + '/actions';
const paired = actions + '/workflows/' + workflow;
const variables = actions + '/variables';
const production = repo + '/environments/production';
const id = (value) => /^[1-9]\d{0,15}$/.test(value) && Number.isSafeInteger(Number(value));
const url = (run) => 'https://github.com/' + backendRepo + '/actions/runs/' + run;
const usage =
  'release-ops.mjs package [--dry-run|--rebuild] | plan --run-id ID | publish --run-id ID | recover';
const directory = join(process.env.LOCALAPPDATA || join(homedir(), '.local', 'state'), 'wolfari');
const stateFile = join(directory, 'release-window.json');

function writeApi(method, path, body) {
  try {
    const response = execFileSync(
      'gh',
      [
        'api',
        '--hostname',
        'github.com',
        '-H',
        'X-GitHub-Api-Version: 2026-03-10',
        '-X',
        method,
        path,
        ...(body ? ['--input', '-'] : []),
      ],
      {
        input: JSON.stringify(body),
        timeout: 30000,
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'ignore'],
      },
    );
    return response.length ? JSON.parse(response) : {};
  } catch {
    throw new ReleaseError(
      'GitHub write outcome unknown. Check the Actions run and recover before retrying.',
    );
  }
}

function journal(state, first = false) {
  checkLocal(directory, false, true);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const path = first ? stateFile : stateFile + '.' + randomBytes(8).toString('hex');
  checkLocal(path, true, true);
  writeFileSync(path, JSON.stringify(state), { mode: 0o600, flag: 'wx', flush: true });
  if (!first) {
    checkLocal(stateFile, true);
    checkLocal(path, true);
    renameSync(path, stateFile);
  }
}

const hostErrors = new Set([
  'CONFIG_AUDIT_BLOCKED',
  'CONFIG_AUDIT_UNAVAILABLE',
  'CURRENT_CHANGED',
  'EXISTING_APPROVAL',
  'HOST_CHECK_FAILED',
  'HOST_NOT_READY',
  'HOST_VALIDATOR_MISMATCH',
  'INVALID_CURRENT',
  'INVALID_OWNER',
  'INVALID_REQUEST',
  'MIGRATION_APPROVAL_PRESENT',
  'MIGRATION_CONFIRMATION_REQUIRED',
  'MISSING_CONFIG_AUDIT',
  'MISSING_SCHEMA',
  'NOT_OUR_APPROVAL',
  'PREPARED_DIGEST_CONFLICT',
  'RELEASE_LOCK_BUSY',
  'REVIEWED_INSTALLER_REQUIRED',
  'SCHEMA_CHANGED',
  'FORWARD_SCHEMA_DRIFT',
  'SCHEMA_OR_CONFIG_BLOCKED',
  'TRIP_SCHEMA_DRIFT',
  'UNSAFE_LOCK',
  'UNTRUSTED_PATH',
  'WRONG_INSTANCE',
]);

function host(operation, state) {
  const installer = createHash('sha256')
    .update(readFileSync(new URL('../deployment/install-release.sh', import.meta.url)))
    .digest('hex');
  const args = [
    operation,
    state.backend,
    state.web,
    state.digest,
    state.schema,
    state.session,
    state.base,
    installer,
  ];
  const result = releaseWindow(args, windowProgram(operation, state.client));
  const output = result.stdout?.trim() || '';
  check(
    result.status === 0,
    hostErrors.has(output) ? output : 'Administrator SSH failed. Check host and lock.',
  );
  try {
    const parsed = JSON.parse(output);
    if (operation !== 'close') {
      showHost(parsed, () => {});
      if (['open', 'open-v026', 'open-65', 'open-66', 'open-67'].includes(operation))
        check(
          parsed.digest === state.base && parsed.migration === state.migration,
          'Current changed',
        );
    }
    return parsed;
  } catch {
    throw new ReleaseError('Invalid administrator response');
  }
}

function settings(api) {
  const list = api(variables + '?per_page=100');
  check(list.total_count === list.variables.length, 'Incomplete repository variable inventory');
  const get = (name) => list.variables.find((v) => v.name === name)?.value;
  const enabled = get('DEPLOY_ENABLED');
  check(['true', 'false'].includes(enabled), 'Missing or invalid DEPLOY_ENABLED');
  return { enabled, session: get('DEPLOY_SESSION') };
}

function activeRuns(api) {
  // Filtering on individual live states also finds reruns of old candidates.
  const result = new Set();
  for (const status of ['waiting', 'pending', 'queued', 'in_progress', 'requested']) {
    const page = api(paired + '/runs?status=' + status + '&per_page=100');
    check(page.total_count === page.workflow_runs.length, 'Incomplete active run inventory');
    for (const run of page.workflow_runs)
      if (run.status !== 'completed') result.add(String(run.id));
  }
  return [...result];
}

export function secrets(api, candidate) {
  const names = api(production + '/secrets?per_page=100').secrets.map((s) => s.name);
  const vars = api(production + '/variables?per_page=100').variables;
  check(
    ['DEPLOY_SSH_KEY', 'DEPLOY_KNOWN_HOSTS'].every((key) => names.includes(key)) &&
      ['DEPLOY_HOST', 'DEPLOY_USER'].every((key) => vars.some((v) => v.name === key && v.value)),
    'Missing production SSH configuration',
  );
  const oauth = [backendRepo, webRepo].map(
    (r) => api('repos/' + r + '/actions/variables/VITE_GOOGLE_OAUTH_CLIENT_ID').value,
  );
  check(
    oauth[0] && oauth[0] === oauth[1] && candidate.client === clientFingerprint(oauth[0]),
    'Verify public OAuth client settings on both builds',
  );
}

function dispatch(write, inputs) {
  const response = write('POST', paired + '/dispatches', { ref: 'main', inputs });
  check(id(response.workflow_run_id), 'Unknown dispatch result. Inspect Actions before retrying.');
  return String(response.workflow_run_id);
}

export async function requestPackage({
  dry = false,
  rebuild = false,
  api = github,
  write = writeApi,
} = {}) {
  const backend = await mainSha(backendRepo, api);
  const web = await mainSha(webRepo, api);
  await checkCI(webRepo, web, api);
  await checkCI(backendRepo, backend, api);
  const inputs = { deploy: false, web_sha: web, rebuild };
  return { backend, web, inputs, run: dry ? 'dry-run' : url(dispatch(write, inputs)) };
}

function ownership(state, api) {
  const config = settings(api);
  check(
    config.session === sessionBinding(state),
    'Session ownership changed. Reconcile with the operator.',
  );
  return config.enabled;
}

const live = {
  api: github,
  write: writeApi,
  host,
  journal,
  wait: () => sleep(60000),
  now: Date.now,
  log: console.log,
  runs: activeRuns,
  remove: () => {
    checkLocal(stateFile, true);
    unlinkSync(stateFile);
  },
  verify: async (c, state) => {
    secrets(github, c);
    await checkEnvironment();
    await recheckCandidate(c);
    // After confirmation re-validate host under its lock before any GitHub write.
    // The later open repeats this atomically with granting the exact digest.
    if (!state.deployId) {
      const active = host('plan', state);
      check(
        active.digest === state.base && active.migration === state.migration,
        'Active release changed. Start a new plan.',
      );
    }
  },
};

function title(state) {
  return 'Promote ' + state.session + ' / ' + state.runId + ' / ' + state.artifactId;
}

async function ownedRun(state, api, closing = false) {
  // A ref race can invalidate an otherwise authentic dispatch. Never grant it,
  // but allow reconciliation once its own run is terminal.
  const head = closing ? api(actions + '/runs/' + state.deployId).head_sha : state.backend;
  const run = await releaseRun(state.deployId, head, api);
  check(
    (closing || run.run_attempt === 1) &&
      run.display_title === title(state) &&
      run.actor?.id === state.actor &&
      run.event === 'workflow_dispatch',
    'Unexpected deployment run or rerun',
  );
  return run;
}

function pending(state, api) {
  const list = api(actions + '/runs/' + state.deployId + '/pending_deployments');
  return (
    list.length === 1 && list[0].environment?.name === 'production' && list[0].reviewers?.length > 0
  );
}

export async function closeWindow(state, io = live) {
  const { api, write } = io;
  const config = settings(api);
  if (config.session === undefined && config.enabled === 'false' && !state.grant) {
    io.remove();
    return;
  }
  ownership(state, api);
  // A new package cannot use this binding. Never close on top of another promotion.
  for (const other of io.runs(api)) {
    if (other === state.deployId) continue;
    const run = api(actions + '/runs/' + other);
    check(
      run.run_number !== state.number || !state.grant,
      'Conflicting promotion. Inspect Actions before recover.',
    );
  }
  if (state.deployId) {
    const run = await ownedRun(state, api, true);
    check(
      run.status === 'completed' ||
        (run.status === 'waiting' && pending(state, api)) ||
        (!state.grant && ['requested', 'queued', 'pending', 'in_progress'].includes(run.status)),
      'Installation may be running. Wait for a terminal run and recover.',
    );
    if (run.status !== 'completed')
      io.log('Cancel or reject ' + url(state.deployId) + ' before another attempt.');
  }
  // A host failure must not leave GitHub enabled. Keep session ownership
  // and the journal until the exact host marker is reconciled.
  if (ownership(state, api) === 'true')
    write('PATCH', variables + '/DEPLOY_ENABLED', { name: 'DEPLOY_ENABLED', value: 'false' });
  check(ownership(state, api) === 'false', 'Verify DEPLOY_ENABLED');
  if (state.grant) {
    check(io.host('close', state).closed === true, 'Could not revoke root approval');
    state.grant = false;
    io.journal(state);
  }
  check(ownership(state, api) === 'false', 'Release window changed during revocation');
  write('DELETE', variables + '/DEPLOY_SESSION');
  const final = settings(api);
  check(
    final.enabled === 'false' && final.session === undefined,
    'Verify the release window manually',
  );
  io.remove();
  io.log('Closed. DEPLOY_ENABLED=false');
}

function transition(kind) {
  if (kind === 'TRIP_V026')
    return {
      operation: 'open-v026',
      label: 'Trip V025 -> V026 (selected_locations.position)',
      consent: 'MIGRATE V026',
    };
  if (kind === 'FORWARD_65')
    return {
      operation: 'open-65',
      label: '59 -> 65 (Trip V027, Travel V011-V013, Finance V010, Automation V012)',
      consent: 'MIGRATE 59 TO 65',
    };
  if (kind === 'FORWARD_66')
    return {
      operation: 'open-66',
      label: '65 -> 66 (Travel V014)',
      consent: 'MIGRATE 65 TO 66',
    };
  if (kind === 'FORWARD_67')
    return {
      operation: 'open-67',
      label: '66 -> 67 (Identity V004)',
      consent: 'MIGRATE 66 TO 67',
    };
  check(kind == null, 'Unknown schema transition.');
  return null;
}

export async function publish(state, candidate, io = live) {
  const { api, write } = io;
  check(
    state.migration == null ||
      (transition(state.migration) &&
        state.migrationConsent === state.digest &&
        /^[a-f0-9]{64}$/.test(state.digest)),
    'Explicit migration confirmation required.',
  );
  await io.verify(candidate, state);
  await yieldEvents();
  check(!io.interrupted?.(), 'Canceled before publish.');
  const config = settings(api);
  check(
    config.enabled === 'false' && config.session === undefined && !io.runs(api).length,
    'Busy window or paired workflow. Inspect Actions and recover any unfinished session.',
  );
  const latest = api(paired + '/runs?per_page=1').workflow_runs[0];
  check(Number.isSafeInteger(latest?.run_number), 'Cannot reserve a promotion run');
  state.number = latest.run_number + 1;
  await yieldEvents();
  check(!io.interrupted?.(), 'Canceled before publish.');
  io.journal(state, true);
  try {
    // Repository variable creation is exclusive. Never update an existing session.
    write('POST', variables, { name: 'DEPLOY_SESSION', value: sessionBinding(state) });
    check(
      ownership(state, api) === 'false' && !io.runs(api).length,
      'Window changed during acquisition',
    );
    await yieldEvents();
    check(!io.interrupted?.(), 'Interrupted. Check Actions before another attempt.');
    write('PATCH', variables + '/DEPLOY_ENABLED', { name: 'DEPLOY_ENABLED', value: 'true' });
    check(ownership(state, api) === 'true', 'Window not enabled');
    await yieldEvents();
    check(!io.interrupted?.(), 'Interrupted. Check Actions before another attempt.');
    state.deployId = dispatch(write, {
      deploy: true,
      candidate_run_id: state.runId,
      candidate_artifact_id: state.artifactId,
      session: state.session,
    });
    io.journal(state);
    const link = url(state.deployId);
    await yieldEvents();
    check(!io.interrupted?.(), 'Interrupted after dispatch. Check ' + link);
    io.log('Preflight ' + link + ' - wait for the review instruction.');
    let deadline = io.now() + 15 * 60000;
    let installing = false;
    while (io.now() < deadline) {
      await io.wait();
      const run = await ownedRun(state, api);
      if (run.status === 'completed') {
        check(
          state.grant && run.conclusion === 'success',
          'Deployment failed or canceled. Inspect ' + link,
        );
        io.log('Workflow succeeded. Verify current and live service state.');
        return;
      }
      if (io.interrupted?.() && run.status === 'waiting')
        throw new ReleaseError(
          'Interrupted before deployment. Reject the pending run. Do not retry.',
        );
      if (!state.grant && run.status === 'waiting' && pending(state, api)) {
        check(
          run.run_number === state.number,
          'Dispatch collision. Reject and start a new window.',
        );
        await yieldEvents();
        check(!io.interrupted?.(), 'Interrupted. Reject the pending run before trying again.');
        await io.verify(candidate, state);
        check(
          ownership(state, api) === 'true' &&
            io.runs(api).every((r) => r === state.deployId) &&
            pending(state, api),
          'Review window changed',
        );
        await yieldEvents();
        check(!io.interrupted?.(), 'Interrupted. Check Actions before another attempt.');
        state.grant = true; // Journal intent before SSH so a lost response can be reconciled.
        io.journal(state);
        await yieldEvents();
        check(!io.interrupted?.(), 'Interrupted. Check Actions before another attempt.');
        io.host(transition(state.migration)?.operation ?? 'open', state);
        deadline = io.now() + 15 * 60000;
        await yieldEvents();
        check(!io.interrupted?.(), 'Interrupted. Check Actions before another attempt.');
        if (io.onReview) await io.onReview(state.deployId);
        else
          io.log('Review deployments > production > Approve and deploy within 15 minutes: ' + link);
      } else if (state.grant && !installing && run.status === 'in_progress') {
        installing = true;
        deadline = io.now() + 40 * 60000;
      }
    }
    throw new ReleaseError('Timeout. Check or reject ' + link);
  } finally {
    try {
      await closeWindow(state, io);
    } catch {
      throw new ReleaseError(
        'Window not reconciled. Release outcome or closure unconfirmed. Do not retry. Check Actions and run recover on this machine after any installer finishes.',
      );
    }
  }
}

async function main(args) {
  const [command = 'help', flag, value] = args;
  if (command === 'help' || command === '--help') return console.log(usage);
  if (command === 'package') {
    check(args.length <= 2 && (!flag || ['--dry-run', '--rebuild'].includes(flag)), usage);
    console.log(await requestPackage({ dry: flag === '--dry-run', rebuild: flag === '--rebuild' }));
    return;
  }
  if (command === 'recover' && args.length === 1) {
    checkLocal(stateFile, true);
    const state = JSON.parse(readFileSync(stateFile, 'utf8'));
    check(
      /^[0-9a-f]{32}$/.test(state.session) && (!state.deployId || id(state.deployId)),
      'Invalid journal',
    );
    return closeWindow(state);
  }
  check(
    ['publish', 'plan'].includes(command) && args.length === 3 && flag === '--run-id' && id(value),
    usage,
  );
  return runRelease({ candidate: { runId: value }, publish: command === 'publish' });
}

export function sameCandidate(pin, candidate) {
  for (const key of [
    'runId',
    'artifactId',
    'attempt',
    'artifactDigest',
    'digest',
    'backend',
    'web',
    'client',
    'expiresAt',
  ]) {
    if (Object.hasOwn(pin, key))
      check(candidate[key] === pin[key], 'Candidate changed. Start a new plan.');
  }
}

export function idleWindow(api = github) {
  checkLocal(stateFile, true, true);
  check(!existsSync(stateFile), 'Unfinished local session. Inspect Actions and run recover.');
  const config = settings(api);
  check(
    config.enabled === 'false' && config.session === undefined,
    'Busy release window. Check ownership before recovery.',
  );
}

function showHost(active, log) {
  check(active.migration === null || transition(active.migration), 'Unknown schema transition.');
  check(
    active.services?.status === 13 &&
      active.services.health === 14 &&
      active.config &&
      ['unknown', 'deprecated'].every(
        (k) => Number.isSafeInteger(active.config[k]) && active.config[k] >= 0,
      ),
    'Missing host health or configuration evidence.',
  );
  check(
    /^[a-f0-9]{40}$/.test(active.backend) &&
      /^[a-f0-9]{40}$/.test(active.web) &&
      /^[a-f0-9]{64}$/.test(active.digest),
    'Invalid current release.',
  );
  log('Current ' + active.backend + ' / ' + active.web + ' tar=' + active.digest);
  log(
    'VPS status 13/13, health 14/14, migration: ' +
      (transition(active.migration)?.label ?? 'none') +
      ', window closed. Config 06: validated; deprecated=' +
      active.config.deprecated +
      ', unknown=' +
      active.config.unknown,
  );
}

export function auditCurrent(current, log) {
  const client = clientFingerprint(
    github(repo + '/actions/variables/VITE_GOOGLE_OAUTH_CLIENT_ID').value,
  );
  secrets(github, { client });
  const active = host('audit', {
    ...current,
    client,
    schema: '0'.repeat(64),
    base: current.digest,
    session: '0'.repeat(32),
  });
  check(
    active.backend === current.backend &&
      active.web === current.web &&
      active.digest === current.digest,
    'Active release changed. Start a new plan.',
  );
  showHost(active, log);
  reviewConfig(active, current, log, github, false);
}

export async function confirmRelease(state, ask) {
  delete state.migrationConsent;
  const step = transition(state.migration);
  if (step) {
    check(
      (await ask(
        'Accept ' +
          step.label +
          ', maintenance downtime and no automatic backup or rollback? Type ' +
          step.consent +
          ': ',
      )) === step.consent,
      'Canceled before migration approval.',
    );
  }
  check(
    (await ask('Publish this exact pair and tar SHA256? Type PUBLISH: ')) === 'PUBLISH',
    'Canceled before publish.',
  );
  if (step) state.migrationConsent = state.digest;
}

export async function runRelease({
  candidate: pin,
  publish: execute = false,
  onReview,
  log = console.log,
}) {
  idleWindow();
  return withPackageDirectory(async (temp) => {
    const candidate = await validateCandidate({
      runId: pin.runId,
      artifactId: pin.artifactId,
      directory: temp,
    });
    sameCandidate(pin, candidate);
    secrets(github, candidate);
    const { backend, web, digest, runId, artifactId, schema, expiresAt, client } = candidate;
    const state = {
      backend,
      web,
      digest,
      runId,
      artifactId,
      client,
      grant: false,
      schema: createHash('sha256').update(JSON.stringify(schema)).digest('hex'),
      session: randomBytes(16).toString('hex'),
      base: '0'.repeat(64),
      actor: github('user').id,
    };
    check(id(state.actor), 'GitHub account unavailable.');
    log('Target ' + backend + ' / ' + web);
    log(
      'Package ' +
        candidate.runUrl +
        ' attempt=' +
        candidate.attempt +
        ' source=' +
        candidate.event,
    );
    log(
      'Artifact ' +
        artifactId +
        ' expires=' +
        new Date(expiresAt).toISOString() +
        ' zip=' +
        candidate.artifactDigest +
        ' tar=' +
        digest,
    );
    log('Push CI passed: ' + candidate.backendCI + ' ' + candidate.webCI);
    const active = host('plan', state);
    state.base = active.digest;
    state.migration = active.migration;
    showHost(active, log);
    if (state.migration)
      log(
        transition(state.migration).label +
          ' requires ' +
          transition(state.migration).consent +
          ' before PUBLISH. No automatic backup. A failed upgrade can leave writers stopped until manual recovery.',
      );
    reviewConfig(active, candidate, log, github, execute);
    check(
      !activeRuns(github).length,
      'Busy paired workflow. Wait for completion and start a fresh plan.',
    );
    log(
      'Plan: promote the existing package after PUBLISH and GitHub production review. No rebuild.',
    );
    if (!execute) return;
    check(process.stdin.isTTY && process.stdout.isTTY, 'Interactive confirmation required');
    const prompt = createInterface({ input: process.stdin, output: process.stdout });
    const cancel = new AbortController();
    prompt.on('SIGINT', () => cancel.abort());
    try {
      const signal = AbortSignal.any([cancel.signal, AbortSignal.timeout(300000)]);
      await confirmRelease(state, (message) =>
        prompt.question(message, { signal }).catch(() => {
          throw new ReleaseError('Canceled or timed out before publish.');
        }),
      );
    } finally {
      prompt.close();
    }
    // Ctrl+C never tears down a running installer or a window being reconciled.
    const interrupt = () => {
      cancel.abort();
      log('Interrupt received. Waiting for safe closure. Do not retry.');
    };
    process.on('SIGINT', interrupt);
    try {
      await publish(state, candidate, {
        ...live,
        log,
        onReview,
        interrupted: () => cancel.signal.aborted,
      });
      return { deployId: state.deployId, closed: true };
    } finally {
      process.off('SIGINT', interrupt);
    }
  });
}

if (isEntrypoint(import.meta))
  main(process.argv.slice(2)).catch((error) => {
    console.error(
      !(error instanceof ReleaseError)
        ? 'Check local tools, journal and permissions.'
        : error.message,
    );
    process.exitCode = 1;
  });
