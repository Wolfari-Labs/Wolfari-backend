// Run only from a reviewed checkout on the administrator's computer.
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  renameSync,
  unlinkSync,
} from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { isEntrypoint } from './cli-entrypoint.mjs';
import {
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
    throw Error('GitHub write outcome unknown. Check the Actions run and recover before retrying.');
  }
}

function journal(state, first = false) {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const path = first ? stateFile : stateFile + '.' + randomBytes(8).toString('hex');
  writeFileSync(path, JSON.stringify(state), { mode: 0o600, flag: 'wx', flush: true });
  if (!first) renameSync(path, stateFile);
}

function host(operation, state) {
  const target = process.env.WOLFARI_ADMIN_TARGET;
  const key = process.env.WOLFARI_ADMIN_KEY;
  check(
    /^[a-z_][a-z0-9_-]*@[a-zA-Z0-9][a-zA-Z0-9.-]*$/.test(target || '') &&
      isAbsolute(key || '') &&
      existsSync(key),
    'Set WOLFARI_ADMIN_TARGET and WOLFARI_ADMIN_KEY outside Git.',
  );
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
  check(
    ['open', 'plan', 'close'].includes(operation) &&
      args
        .slice(1)
        .every(
          (v, i) =>
            typeof v === 'string' &&
            /^[a-f0-9]+$/.test(v) &&
            v.length === [40, 40, 64, 64, 32, 64, 64][i],
        ),
    'Invalid journal fields',
  );
  const result = spawnSync(
    'ssh',
    [
      '-T',
      '-o',
      'BatchMode=yes',
      '-o',
      'IdentitiesOnly=yes',
      '-o',
      'StrictHostKeyChecking=yes',
      '-o',
      'ConnectTimeout=10',
      '-i',
      key,
      target,
      'sudo -n python3 -I - ' + args.join(' '),
    ],
    {
      input: readFileSync(new URL('../deployment/release-window.py', import.meta.url)),
      timeout: 85000,
      windowsHide: true,
      encoding: 'utf8',
    },
  );
  const output = result.stdout?.trim() || '';
  check(
    result.status === 0,
    /^[A-Z_]{3,48}$/.test(output) ? output : 'Administrator SSH failed. Check host and lock.',
  );
  try {
    return JSON.parse(output);
  } catch {
    throw Error('Invalid administrator response');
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
  remove: () => unlinkSync(stateFile),
  verify: async (c) => {
    secrets(github, c);
    await checkEnvironment();
    await recheckCandidate(c);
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

export async function publish(state, candidate, io = live) {
  const { api, write } = io;
  await io.verify(candidate);
  const config = settings(api);
  check(
    config.enabled === 'false' && config.session === undefined && !io.runs(api).length,
    'Busy window or paired workflow. Inspect Actions and recover any unfinished session.',
  );
  const latest = api(paired + '/runs?per_page=1').workflow_runs[0];
  check(Number.isSafeInteger(latest?.run_number), 'Cannot reserve a promotion run');
  state.number = latest.run_number + 1;
  io.journal(state, true);
  try {
    // Repository variable creation is exclusive. Never update an existing session.
    write('POST', variables, { name: 'DEPLOY_SESSION', value: sessionBinding(state) });
    check(
      ownership(state, api) === 'false' && !io.runs(api).length,
      'Window changed during acquisition',
    );
    write('PATCH', variables + '/DEPLOY_ENABLED', { name: 'DEPLOY_ENABLED', value: 'true' });
    check(ownership(state, api) === 'true', 'Window not enabled');
    state.deployId = dispatch(write, {
      deploy: true,
      candidate_run_id: state.runId,
      candidate_artifact_id: state.artifactId,
      session: state.session,
    });
    io.journal(state);
    const link = url(state.deployId);
    io.log('Preflight ' + link + ' — wait for the review instruction.');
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
      if (!state.grant && run.status === 'waiting' && pending(state, api)) {
        check(
          run.run_number === state.number,
          'Dispatch collision. Reject and start a new window.',
        );
        await io.verify(candidate);
        check(
          ownership(state, api) === 'true' &&
            io.runs(api).every((r) => r === state.deployId) &&
            pending(state, api),
          'Review window changed',
        );
        state.grant = true; // Journal intent before SSH so a lost response can be reconciled.
        io.journal(state);
        io.host('open', state);
        deadline = io.now() + 15 * 60000;
        io.log('Review deployments → production → Approve and deploy within 15 minutes: ' + link);
      } else if (state.grant && !installing && run.status === 'in_progress') {
        installing = true;
        deadline = io.now() + 40 * 60000;
      }
    }
    throw Error('Timeout. Check or reject ' + link);
  } finally {
    try {
      await closeWindow(state, io);
    } catch {
      throw Error(
        'Window not reconciled. Check Actions and run recover after any installer finishes.',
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
  check(!existsSync(stateFile), 'Unfinished local session. Inspect Actions and run recover.');
  const temp = await mkdtemp(join(tmpdir(), 'wolfari-plan-'));
  try {
    const candidate = await validateCandidate({ runId: value, directory: temp });
    secrets(github, candidate);
    const { backend, web, digest, runId, artifactId, schema, expiresAt } = candidate;
    const state = {
      backend,
      web,
      digest,
      runId,
      artifactId,
      grant: false,
      schema: createHash('sha256').update(JSON.stringify(schema)).digest('hex'),
      session: randomBytes(16).toString('hex'),
      base: '0'.repeat(64),
      actor: github('user').id,
    };
    const active = host('plan', state);
    state.base = active.digest;
    console.log('Current', active.backend, active.web, active.digest);
    console.log('Candidate', { backend, web, digest, runId, artifactId, expiresAt });
    console.log(candidate.runUrl, candidate.backendCI, candidate.webCI);
    if (command === 'plan') return;
    check(process.stdin.isTTY && process.stdout.isTTY, 'Interactive confirmation required');
    const prompt = createInterface({ input: process.stdin, output: process.stdout });
    try {
      check(
        (await prompt.question('Publish this exact pair and tar SHA256? Type PUBLISH: ', {
          signal: AbortSignal.timeout(300000),
        })) === 'PUBLISH',
        'Canceled',
      );
    } finally {
      prompt.close();
    }
    await publish(state, candidate);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}

if (isEntrypoint(import.meta))
  main(process.argv.slice(2)).catch((error) => {
    console.error(
      error.code || error.name === 'SyntaxError'
        ? 'Check local tools, journal and permissions.'
        : error.message,
    );
    process.exitCode = 1;
  });
