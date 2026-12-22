import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { activeReceipt, discoverRelease, readOps } from './release-discovery.mjs';
import { runRelease } from './release-ops.mjs';
import { operatorDiff } from './operator-changes.mjs';
import { createBackup } from './operator-backup.mjs';
import { isEntrypoint } from './cli-entrypoint.mjs';
import { apps } from './config.mjs';
import { healthEndpoints } from './trial-health.mjs';
import { backendRepo, webRepo, mainSha, ReleaseError } from './release-candidate.mjs';

const aliases = new Map(
  apps.map(({ name, service }) => [
    name,
    service ?? (name === 'api-gateway' ? 'gateway' : 'export'),
  ]),
);
const checks = apps.flatMap(({ name }) =>
  healthEndpoints(name).map((endpoint) => name + '/' + endpoint),
);
const units = apps.map(({ name }) => 'wolfari@' + name + '.service');
const statusChecks = [
  ...units,
  'wolfari-infra.service',
  'caddy.service',
  'wolfari-production-postgres-1',
  'wolfari-production-rabbitmq-1',
  'wolfari-production-minio-1',
  'wolfari-routing-driving-1',
];
const doctorChecks = [
  'version',
  'production-marker',
  'config-permissions',
  ...units,
  'configuration',
  ...checks,
];
const usage = [
  'wolfari plan | status | version | health | errors | doctor',
  'wolfari readiness | features | backup status | releases | migrations | rollback plan',
  'wolfari logs APP [--since 15m|1h|24h] [--level info|warn|error|fatal]',
  'wolfari deploy [--no-browser]   Wait for a package, confirm PUBLISH, then review production.',
  'APP = ' + [...aliases.values()].join(' | ') + ' (or full application name)',
  'wolfari diff | config diff',
  'wolfari backup create   Requests a cold backup after interactive maintenance confirmation.',
  'Read-only except deploy and backup create. See deployment/WINDOWS_CLI.md.',
].join('\n');

const backupChecks = ['backup-setup', 'backup-local'];
const diagnostics = {
  readiness: [
    'doctor-full',
    'runtime',
    'trip-outbox',
    'finance-outbox',
    ...backupChecks,
    'features',
    'disk',
  ],
  features: [
    'TRIP_MEMBERSHIP_LIFECYCLE_ENABLED',
    'TRIP_OUTBOX_ENABLED',
    'DSS_CAPABILITIES_ENABLED',
    'FINANCE_OUTBOX_ENABLED',
    'PAYOS_MODE',
    'MOMO_CHECKOUT_MODE',
    'MOMO_SANDBOX_MODE',
    'AUTOMATION_DRESSCODE_NOTIFICATION_ENABLED',
    'AUTOMATION_FINANCE_NOTIFICATION_ENABLED',
    'REMINDER_WORKER_ENABLED',
    'PRICE_WATCH_WORKER_ENABLED',
    'PUSH_DELIVERY_ENABLED',
    'VITE_TRAVEL_DSS_OPTIMIZE',
    'VITE_TRAVEL_DSS_VALIDATE',
  ],
  migrations: ['identity', 'trip', 'travel', 'finance', 'automation'].map(
    (name) => 'migrations-' + name,
  ),
  'backup status': backupChecks,
  releases: [],
  'rollback plan': ['rollback'],
};

function parse(args) {
  const [command, arg] = args;
  if (args.length === 1 && command === 'diff') return { command };
  if (
    args.length === 2 &&
    ((command === 'config' && arg === 'diff') || (command === 'backup' && arg === 'create'))
  )
    return { command: command + ' ' + arg };
  if (!args.length || (args.length === 1 && command === '--help')) return { command: 'help' };
  if (
    args.length === 1 &&
    ['plan', 'status', 'version', 'health', 'errors', 'doctor', 'deploy'].includes(command)
  )
    return { command };
  const diagnostic = args.join(' ');
  if (Object.hasOwn(diagnostics, diagnostic) && args.every((value) => /^[a-z]+$/.test(value)))
    return { command: diagnostic };
  if (args.length === 2 && command === 'deploy' && arg === '--no-browser')
    return { command, noBrowser: true };
  if (command === 'logs' && args.every((value) => /^[a-z0-9-]+$/.test(value))) {
    const alias = aliases.get(arg) ?? arg;
    const filters = args.slice(2);
    if (
      [...aliases.values()].includes(alias) &&
      (!filters.length ||
        /^(?: --since (?:15m|1h|24h))?(?: --level (?:info|warn|error|fatal))?$/.test(
          ' ' + filters.join(' '),
        ))
    )
      return { command, alias, filters };
  }
}

function valid(ok) {
  if (!ok)
    throw new ReleaseError(
      'Incomplete or invalid VPS evidence. Check SSH, host pin and wolfari-ops.',
    );
}

function structured({ status, stdout }) {
  let result;
  try {
    result = JSON.parse(stdout);
  } catch {
    valid(false);
  }
  valid(
    [0, 1].includes(status) &&
      result?.ok === (status === 0) &&
      Array.isArray(result.results) &&
      result.results.length > 0 &&
      result.results.every((r) => typeof r?.check === 'string' && typeof r.ok === 'boolean') &&
      result.results.every((r) => r.ok) === result.ok,
  );
  return result;
}

const sha = (value) => typeof value === 'string' && /^[a-f0-9]{40}$/.test(value);
async function version(io, candidate) {
  const args = ['version', ...(candidate ? ['--expect-digest', candidate.digest] : []), '--json'];
  const response = await io.readOps(args);
  const active = activeReceipt(response);
  io.log(
    'Active ' +
      active.backend +
      ' / ' +
      active.web +
      ' tar=' +
      active.digest +
      ' processes=' +
      apps.length,
  );
  if (candidate) {
    valid(
      structured(response).results[0].digestMatch === true &&
        active.digest === candidate.digest &&
        active.backend === candidate.backend &&
        active.web === candidate.web,
    );
    return 0;
  }
  const [backend, web] = await Promise.all([io.mainSha(backendRepo), io.mainSha(webRepo)]);
  valid(sha(backend) && sha(web));
  io.log('Main   ' + backend + ' / ' + web);
  io.log(
    backend === active.backend
      ? web === active.web
        ? 'UP_TO_DATE'
        : 'WEB_CHANGED'
      : web === active.web
        ? 'BACKEND_CHANGED'
        : 'BOTH_CHANGED',
  );
  io.log('Receipt present. Artifact digest and public HTTPS not independently checked.');
  return 0;
}

function statusDetails(row) {
  if (!row) return '';
  const fields = [];
  if (Number.isSafeInteger(row.pid) && row.pid >= 0) fields.push('pid=' + row.pid);
  if (Number.isSafeInteger(row.restarts) && row.restarts >= 0)
    fields.push('restarts=' + row.restarts);
  for (const value of [row.active, row.sub, row.state, row.health]) {
    if (
      [
        'running',
        'healthy',
        'unhealthy',
        'none',
        'starting',
        'paused',
        'restarting',
        'exited',
        'created',
        'dead',
        'active',
        'inactive',
        'failed',
        'auto-restart',
        'unknown',
      ].includes(value)
    )
      fields.push(value);
  }
  if (
    [
      'HTTP_ERROR',
      'TIMEOUT',
      'WRONG_SERVICE',
      'UNHEALTHY',
      'CONNECTION_FAILED',
      'INVALID_JSON',
      'PROBE_FAILED',
      'SYSTEMD_UNAVAILABLE',
      'CONTAINER_UNAVAILABLE',
      'PID_UNAVAILABLE',
    ].includes(row.code)
  )
    fields.push(row.code);
  return fields.length ? ' ' + fields.join(' ') : '';
}

function showChecks(command, expected, rows, ok, log) {
  const matches = new Map();
  for (const row of rows) {
    valid(!matches.has(row.check));
    matches.set(row.check, row);
  }
  let passed = 0;
  for (const check of expected) {
    const row = matches.get(check);
    const pass = row?.ok === true && (command !== 'health' || row.code === 'OK');
    if (pass) passed++;
    log((pass ? 'OK ' : row ? 'FAIL ' : 'UNAVAILABLE ') + check + statusDetails(row));
  }
  if (command === 'health') {
    log(
      apps
        .map(({ name }) => {
          const tests = healthEndpoints(name);
          const count = tests.filter((endpoint) => {
            const row = matches.get(name + '/' + endpoint);
            return row?.ok === true && row.code === 'OK';
          }).length;
          return aliases.get(name) + ' ' + count + '/' + tests.length;
        })
        .join(' | '),
    );
  }
  log(command + ' ' + passed + '/' + expected.length);
  return ok && passed === expected.length && rows.length === expected.length ? 0 : 1;
}

// P0 has no JSON option for these three commands. Never echo an SSH transcript,
// provider message, journal body, arbitrary code or a field that is not in its contract.
function textReport({ status, stdout }, { command, alias, filters = [] }, log) {
  valid([0, 1].includes(status) && typeof stdout === 'string' && stdout.trim().length > 0);
  const lines = stdout.trim().split(/\r?\n/);
  if (command === 'doctor') {
    const rows = lines.map((line) => {
      const [label, check] = line.split(' ');
      valid(['OK', 'FAIL'].includes(label) && (doctorChecks.includes(check) || label === 'FAIL'));
      return { ok: label === 'OK', check };
    });
    return showChecks('doctor', doctorChecks, rows, status === 0, log);
  }
  log(
    'Sample: last ' +
      (filters[0] === '--since' && filters[1] !== '15m' ? filters[1] : '15 minutes') +
      ', at most 50 journal records before filtering. Older records may be omitted.',
  );
  valid(lines.length <= 50);
  if (status !== 0) {
    log('Journal unavailable.');
    return 1;
  }
  for (const line of lines) {
    if (lines.length === 1 && line === 'LOG ' + command + ' code=NO_MATCHING_RECORDS_IN_SAMPLE') {
      log('No matching records in sample.');
      continue;
    }
    const [label, name, time, level, ...fields] = line.split(' ');
    valid(
      label === 'LOG' &&
        aliases.has(name) &&
        (!alias || aliases.get(name) === alias) &&
        /^timestamp=\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(time) &&
        /^level=(info|warn|error|fatal|debug|verbose|unknown)$/.test(level) &&
        (!filters.includes('--level') || level === 'level=' + filters.at(-1)) &&
        (alias || ['level=error', 'level=fatal'].includes(level)),
    );
    const safe = fields.filter(
      (field) =>
        /^requestId=[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(
          field,
        ) ||
        /^code=(INTERNAL_ERROR|INTERNAL|UNKNOWN|UNAVAILABLE|INVALID_ARGUMENT|PERMISSION_DENIED|UNAUTHENTICATED|NOT_FOUND|RESOURCE_NOT_FOUND|RESOURCE_EXHAUSTED|DEADLINE_EXCEEDED|VALIDATION_FAILED|UNAUTHORIZED|FORBIDDEN|BAD_REQUEST|SERVICE_UNAVAILABLE|GATEWAY_TIMEOUT|TOO_MANY_REQUESTS|RATE_LIMITED|HEALTH_FAILED|ECONNREFUSED|ETIMEDOUT|ECONNRESET|EADDRINUSE|ENOTFOUND|EACCES|ENOENT|UNCLASSIFIED)$/.test(
          field,
        ),
    );
    log([name, time, level, ...safe].join(' '));
  }
  return 0;
}

function diagnosticReport(command, response, log) {
  const { results, ok } = structured(response);
  const expected = diagnostics[command];
  const records = new Map();
  const listing = command === 'releases' || command === 'rollback plan';
  const resultCodes = [
    'OK',
    'ENABLED',
    'DISABLED',
    'CURRENT',
    'SAME_SCHEMA',
    'DIFFERENT_SCHEMA',
    'REVIEW_REQUIRED',
  ];
  const problems = [
    'UNAVAILABLE',
    'FAILED',
    'BUSY',
    'UNSAFE',
    'MISSING',
    'STALE',
    'INCOMPLETE',
    'PENDING',
    'DRIFT',
    'BLOCKED',
    'MISMATCH',
    'LOW_SPACE',
  ];
  const count = (n) => Number.isSafeInteger(n) && n >= 0;
  if (
    !ok &&
    results.length === 1 &&
    results[0].check === 'diagnostics' &&
    results[0].code === 'UNAVAILABLE'
  ) {
    log('UNAVAILABLE diagnostics. Check the release, permissions and installed ops version.');
    return 1;
  }
  for (const row of results) {
    const { check, code } = row;
    const pair = listing && /^[a-f0-9]{12}-[a-f0-9]{12}$/.test(check);
    valid(!records.has(check) && (expected.includes(check) || pair));
    valid(
      row.ok
        ? resultCodes.includes(code)
        : problems.includes(code) || (code === 'DISABLED' && check === 'backup-setup'),
    );
    const details = [];
    if (pair)
      valid(
        row.ok
          ? ['CURRENT', 'SAME_SCHEMA', 'DIFFERENT_SCHEMA'].includes(code)
          : code === 'UNAVAILABLE',
      );
    else if (check === 'rollback') valid(!row.ok || code === 'REVIEW_REQUIRED');
    else if (command === 'features') valid(!row.ok || ['ENABLED', 'DISABLED'].includes(code));
    else if (check.endsWith('-outbox') && code !== 'UNAVAILABLE') {
      valid(
        count(row.failed) &&
          count(row.pending) &&
          typeof row.enabled === 'boolean' &&
          ['up', 'down'].includes(row.broker),
      );
      valid(
        row.ok === (row.failed === 0 && row.pending === 0 && (!row.enabled || row.broker === 'up')),
      );
      valid(!row.ok || code === (row.enabled ? 'OK' : 'DISABLED'));
      details.push(
        'enabled=' + row.enabled,
        'broker=' + row.broker,
        'pending=' + row.pending,
        'failed=' + row.failed,
      );
    } else if (check.startsWith('migrations-') && code !== 'UNAVAILABLE') {
      valid(
        count(row.applied) &&
          count(row.expected) &&
          row.expected > 0 &&
          (!row.ok || (row.applied === row.expected && code === 'OK')),
      );
      details.push('applied=' + row.applied, 'expected=' + row.expected);
    } else if (check === 'backup-setup') {
      valid(
        typeof row.serviceReady === 'boolean' &&
          typeof row.timerEnabled === 'boolean' &&
          (!row.ok || (row.serviceReady && row.timerEnabled && code === 'OK')),
      );
      details.push('serviceReady=' + row.serviceReady, 'timerEnabled=' + row.timerEnabled);
    } else if (check === 'backup-local') {
      valid(
        row.confirmedOffsite === false &&
          row.restoreVerified === false &&
          (!row.ok || (code === 'OK' && count(row.ageHours) && row.ageHours < 36)),
      );
      if (count(row.ageHours)) details.push('ageHours=' + row.ageHours);
      details.push('offsite=unverified', 'restore=unverified');
    } else valid(!row.ok || code === 'OK');
    records.set(check, [check, code, ...details].join(' '));
  }
  valid(expected.every((check) => records.has(check)));
  if (listing) {
    valid(
      results.length <= 129 &&
        (!ok || results.filter((row) => row.code === 'CURRENT').length === 1),
    );
    if (command === 'rollback plan' && ok) valid(results.some((row) => row.code === 'SAME_SCHEMA'));
    log(
      'Schema comparison only. No rollback executed or authorized. Verify the archive, data and configuration separately.',
    );
  }
  if (command === 'features')
    log(
      'Configured backend flags and installed Web bundle. Runtime behavior requires a separate check.',
    );
  for (const line of records.values()) log(line);
  return ok ? 0 : 1;
}

async function release(io, { command, noBrowser }) {
  const publish = command === 'deploy';
  if (publish && !io.interactive)
    throw new ReleaseError('Interactive terminal required. No publish started.');
  io.log(
    'Wolfari CLI / Node ' +
      process.versions.node +
      ' / ' +
      process.platform +
      '-' +
      process.arch +
      ' / target linux/amd64',
  );
  io.log(backendRepo + ' + ' + webRepo + ' on github.com');
  const discovery = await io.discoverRelease({ wait: publish, log: io.log });
  const { candidate, status } = discovery;
  if (status === 'UP_TO_DATE') {
    io.log('UP_TO_DATE');
    return 0;
  }
  if (status !== 'READY') {
    io.log(['PENDING', 'MISSING', 'FAILED'].includes(status) ? status : 'UNKNOWN');
    io.log(
      'No publish started. Check both main CI runs and the paired workflow in deployment/PAIRED_RELEASE.md.',
    );
    return 1;
  }
  valid(
    candidate &&
      sha(candidate.backend) &&
      sha(candidate.web) &&
      /^[0-9a-f]{64}$/.test(candidate.digest) &&
      candidate.backend === discovery.backend &&
      candidate.web === discovery.web,
  );
  let reviewed;
  const onReview = (id) => {
    const run = typeof id === 'string' || typeof id === 'number' ? String(id) : '';
    if (
      !publish ||
      reviewed ||
      !/^[1-9]\d{0,15}$/.test(run) ||
      !Number.isSafeInteger(Number(run)) ||
      run === String(candidate.runId)
    )
      throw new ReleaseError(
        'Invalid promotion identity. Do not approve. Check Actions and session ownership.',
      );
    reviewed = run;
    const url = 'https://github.com/' + backendRepo + '/actions/runs/' + run;
    io.log('Review deployments > production > Approve and deploy within 15 minutes: ' + url);
    if (!noBrowser) {
      try {
        io.open(url);
      } catch {
        io.log('Browser unavailable. Open the link above manually.');
      }
    }
  };
  const result = await io.runRelease({ candidate, publish, onReview, log: io.log });
  if (!publish) return 0;
  if (!reviewed || String(result?.deployId) !== reviewed || result?.closed !== true)
    throw new ReleaseError(
      'Promotion or window closure unconfirmed. Inspect Actions and the original journal before recover. Do not republish.',
    );
  io.log('Promote ' + reviewed + ' completed. Window closed. DEPLOY_ENABLED=false.');
  try {
    await version(io, candidate);
    const { ok, results } = structured(await io.readOps(['health', '--json']));
    if (showChecks('health', checks, results, ok, io.log) !== 0) throw new Error();
  } catch {
    throw new ReleaseError(
      'Window closed. Live release or health unconfirmed. Check version, status, health and HTTPS. Do not republish.',
    );
  }
  io.log('Verified active pair, receipt and internal health. Check public HTTPS separately.');
  return 0;
}

export async function runCli(args, io) {
  const options = parse(args);
  if (!options) {
    io.log('Invalid arguments. See wolfari --help.');
    return 2;
  }
  const { command, alias } = options;
  if (command === 'help') {
    io.log(usage);
    return 0;
  }
  try {
    if (['plan', 'deploy'].includes(command)) return await release(io, options);
    if (command === 'version') return await version(io);
    if (command === 'diff' || command === 'config diff')
      return await operatorDiff(command === 'config diff', io);
    if (command === 'backup create') return await createBackup(io);
    if (Object.hasOwn(diagnostics, command))
      return diagnosticReport(command, await io.readOps([...command.split(' '), '--json']), io.log);
    if (['status', 'health'].includes(command)) {
      const { ok, results } = structured(await io.readOps([command, '--json']));
      return showChecks(command, command === 'status' ? statusChecks : checks, results, ok, io.log);
    }
    if (command === 'doctor')
      io.log('Quick checks only. Run wolfari readiness for storage, broker, outboxes and backup.');
    if (command === 'doctor')
      io.log('CLI Node ' + process.versions.node + ' / ' + process.platform + ' / ' + process.arch);
    return textReport(
      await io.readOps(alias ? [command, alias, ...options.filters] : [command]),
      options,
      io.log,
    );
  } catch (error) {
    if (command === 'version') io.log('UNKNOWN');
    io.log(
      error instanceof ReleaseError
        ? error.message
        : command === 'deploy'
          ? 'Outcome unknown. Check Actions and the original session before recover. Do not retry.'
          : 'Check the reviewed CLI, gh authentication, SSH host pin and access. No result confirmed.',
    );
    return 1;
  }
}

if (isEntrypoint(import.meta)) {
  process.chdir(dirname(import.meta.dirname));
  process.exitCode = await runCli(process.argv.slice(2), {
    discoverRelease,
    readOps,
    runRelease,
    mainSha,
    log: console.log,
    interactive: process.stdin.isTTY && process.stdout.isTTY,
    open(url) {
      const system = join(process.env.SystemRoot, 'System32');
      execFileSync(
        join(system, 'rundll32.exe'),
        [join(system, 'url.dll') + ',FileProtocolHandler', url],
        { shell: false, timeout: 5000, windowsHide: true, stdio: 'ignore', cwd: system },
      );
    },
  });
}
