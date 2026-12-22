#!/usr/bin/env node
// Installed separately by an administrator. Only built-ins and reviewed sibling files.
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstat, readFile, readdir, realpath, statfs } from 'node:fs/promises';
import { setTimeout as wait } from 'node:timers/promises';
import { parseEnv, promisify } from 'node:util';
import { isEntrypoint } from './cli-entrypoint.mjs';
import { apps } from './config.mjs';
import { healthEndpoints, probeHealth } from './trial-health.mjs';
import {
  backupStatus,
  features,
  migrations,
  outbox,
  releaseList,
  trusted,
} from './ops-readiness.mjs';

const current = '/srv/wolfari/current';
const config = '/etc/wolfari';
const systemctl = '/usr/bin/systemctl';
const units = apps.map((app) => ({
  ...app,
  alias: app.service ?? (app.name === 'api-gateway' ? 'gateway' : 'export'),
  unit: 'wolfari@' + app.name + '.service',
}));
const allUnits = [...units.map((app) => app.unit), 'wolfari-infra.service', 'caddy.service'];
const help = `wolfari-ops status | health | version [--expect-digest SHA256]  (each supports --json)
wolfari-ops logs APP [--since 15m|1h|24h] [--level info|warn|error|fatal] | errors | disk | doctor [--full]
wolfari-ops readiness | features | backup status | releases | migrations | rollback plan  (each supports --json)
wolfari-ops restart APP --execute
APP = ${units.map((app) => app.alias).join(' | ')}
Read-only except restart. Exit 0 completed, 1 check failed/unavailable, 2 invalid usage.`;
const digestPattern = /^[0-9a-f]{64}$/;
const exec = promisify(execFile);
const host = {
  lstat,
  readdir,
  now: Date.now,
  async dependencies(port) {
    const response = await fetch('http://127.0.0.1:' + port + '/health/dependencies', {
      signal: AbortSignal.timeout(5000),
      redirect: 'error',
    });
    if (!response.ok || !response.headers.get('content-type')?.startsWith('application/json')) {
      await response.body?.cancel();
      throw new Error();
    }
    const chunks = [];
    let bytes = 0;
    for await (const chunk of response.body) {
      bytes += chunk.byteLength;
      if (bytes > 8192) throw new Error();
      chunks.push(chunk);
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  },
  realpath,
  statfs,
  read: (path) => readFile(path, 'utf8'),
  probe: probeHealth,
  wait,
  async run(file, args, timeout = 5000) {
    const { stdout, stderr } = await exec(file, args, {
      cwd: '/',
      shell: false,
      timeout,
      killSignal: 'SIGKILL',
      maxBuffer: 1024 * 1024,
      env: {
        PATH: '/usr/local/bin:/opt/node24/bin:/usr/bin:/bin',
        LC_ALL: 'C',
        WOLFARI_CONFIG_DIR: config,
        SYSTEMD_COLORS: '0',
      },
    });
    if (file === '/usr/bin/journalctl' && stderr.trim()) throw new Error('JOURNAL_WARNING');
    return stdout.trim();
  },
};

const row = (check, ok, details = {}) => ({ check, ok, ...details });
const failed = (check, code) => row(check, false, { code });
const good = (rows) => rows.length > 0 && rows.every((item) => item.ok === true);
const choice = (value, values) => (values.includes(value) ? value : 'unknown');
const number = (value) => (/^\d{1,10}$/.test(value) ? Number(value) : null);

async function service(io, unit, inspect = false) {
  try {
    const properties = [
      'LoadState',
      'ActiveState',
      'SubState',
      'MainPID',
      'NRestarts',
      'Result',
      'Type',
    ];
    if (inspect) properties.push('User', 'Group', 'WorkingDirectory', 'ExecStart');
    const output = await io.run(systemctl, [
      'show',
      '--no-pager',
      '--property=' + properties.join(','),
      unit,
    ]);
    const data = Object.fromEntries(
      output.split('\n').map((line) => {
        const index = line.indexOf('=');
        return [line.slice(0, index), line.slice(index + 1)];
      }),
    );
    const active = choice(data.ActiveState, [
      'active',
      'failed',
      'inactive',
      'activating',
      'deactivating',
      'reloading',
    ]);
    const sub = choice(data.SubState, [
      'running',
      'exited',
      'dead',
      'failed',
      'auto-restart',
      'start',
      'stop',
      'stop-sigterm',
      'start-pre',
      'start-post',
    ]);
    const pid = number(data.MainPID);
    const restarts = number(data.NRestarts);
    const infra = unit === 'wolfari-infra.service';
    const ok =
      data.LoadState === 'loaded' &&
      active === 'active' &&
      restarts !== null &&
      (infra
        ? data.Type === 'oneshot' && sub === 'exited' && data.Result === 'success'
        : sub === 'running' && pid > 0);
    const state = row(unit, ok, { active, sub, pid, restarts });
    if (ok && !infra) {
      const running = await io.lstat('/proc/' + pid).catch(() => null);
      if (!running?.isDirectory()) {
        state.ok = false;
        state.code = 'PID_UNAVAILABLE';
      }
    }
    if (inspect) {
      const app = units.find((candidate) => candidate.unit === unit);
      const command = '/usr/bin/env node scripts/trial.mjs start ' + app.name;
      state.launch =
        data.LoadState === 'loaded' &&
        data.User === 'wolfari' &&
        data.Group === 'wolfari' &&
        data.WorkingDirectory === current + '/Wolfari-backend' &&
        data.Type === 'simple' &&
        data.ExecStart?.split('argv[]=')[1]?.split(' ;')[0] === command &&
        data.ExecStart.startsWith('{ path=/usr/bin/env ; argv[]=') &&
        data.ExecStart.split('argv[]=').length === 2;
    }
    return state;
  } catch {
    return failed(unit, 'SYSTEMD_UNAVAILABLE');
  }
}

async function container(io, name) {
  try {
    const output = await io.run('/usr/bin/docker', [
      'container',
      'inspect',
      '--format',
      '{{.State.Status}} {{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}',
      name,
    ]);
    const [state, health] = output.split(' ');
    return row(
      name,
      state === 'running' &&
        (health === 'healthy' || (name === 'wolfari-routing-driving-1' && health === 'none')),
      {
        state: choice(state, ['running', 'paused', 'restarting', 'exited', 'created', 'dead']),
        health: choice(health, ['none', 'healthy', 'unhealthy', 'starting']),
      },
    );
  } catch {
    return failed(name, 'CONTAINER_UNAVAILABLE');
  }
}

function status(io) {
  return Promise.all([
    ...allUnits.map((unit) => service(io, unit)),
    ...[
      'wolfari-production-postgres-1',
      'wolfari-production-rabbitmq-1',
      'wolfari-production-minio-1',
      'wolfari-routing-driving-1',
    ].map((name) => container(io, name)),
  ]);
}

async function health(io, selected = units) {
  const results = await Promise.all(
    selected.map(async (app) => {
      const endpoints = healthEndpoints(app.name);
      let port;
      try {
        const dir = config + '/apps/' + app.name;
        for (const path of [config, config + '/apps', dir]) await trusted(io, path, true);
        const file = dir + '/.env';
        if ((await trusted(io, file)).size > 1024 * 1024) throw new Error();
        port = parseEnv(await io.read(file))[app.portKey];
      } catch {
        return [failed(app.name, 'CONFIG_UNREADABLE')];
      }
      if (!/^\d{4,5}$/.test(port) || +port < 1024 || +port > 65535)
        return [failed(app.name, 'INVALID_PORT')];
      if (!endpoints.length) return [failed(app.name, 'MISSING_CONTRACT')];
      return Promise.all(
        endpoints.map(async (endpoint) => {
          const check = app.name + '/' + endpoint;
          try {
            const result = await io.probe(app.name, port, endpoint);
            return row(check, result.ok === true && result.code === 'OK', { code: result.code });
          } catch {
            return failed(check, 'PROBE_FAILED');
          }
        }),
      );
    }),
  );
  return results.flat();
}

// Never execute tools through a mutable current link. Pin to a trusted release first.
async function version(io, expected, states) {
  let stage = 'CURRENT_MISSING_OR_UNSAFE';
  const details = { publicServing: 'unverified' };
  try {
    for (const path of ['/srv', '/srv/wolfari', '/srv/wolfari/releases'])
      await trusted(io, path, true);
    const link = await io.lstat(current);
    if (!link.isSymbolicLink() || link.uid !== 0) throw new Error();
    const release = await io.realpath(current);
    if (!/^\/srv\/wolfari\/releases\/[a-f0-9]{12}-[a-f0-9]{12}$/.test(release)) throw new Error();
    await trusted(io, release, true);
    details.release = release;
    stage = 'MANIFEST_MISSING_OR_INVALID';
    const path = release + '/release-manifest.json';
    if ((await trusted(io, path)).size >= 16 * 1024 * 1024) throw new Error();
    const manifest = JSON.parse(await io.read(path));
    const backend = manifest.repositories?.['Wolfari-backend'];
    const web = manifest.repositories?.['Wolfari-web-new'];
    if (
      manifest.kind !== 'paired-prebuilt-v2' ||
      manifest.platform !== 'linux/amd64' ||
      Object.keys(manifest.repositories).length !== 2 ||
      ![backend, web].every((sha) => typeof sha === 'string' && /^[a-f0-9]{40}$/.test(sha))
    )
      throw new Error();
    details.backend = backend;
    details.web = web;
    details.pairMatch = release.endsWith('/' + backend.slice(0, 12) + '-' + web.slice(0, 12));
    stage = 'PREPARED_MISSING_OR_INVALID';
    if ((await trusted(io, release + '/.prepared')).size > 65) throw new Error();
    const digest = (await io.read(release + '/.prepared')).trim();
    if (!digestPattern.test(digest)) throw new Error();
    details.prepared = digest;
    details.digestMatch = expected ? digest === expected : 'unverified';
    const processes = states ?? (await Promise.all(units.map((app) => service(io, app.unit))));
    const checked = await Promise.all(
      processes.map(async (state) => {
        if (!state.ok) return false;
        try {
          return (
            (await io.realpath('/proc/' + state.pid + '/cwd')) === release + '/Wolfari-backend'
          );
        } catch {
          return false;
        }
      }),
    );
    details.processesMatched = checked.filter(Boolean).length;
    stage = 'CURRENT_CHANGED';
    if ((await io.realpath(current)) !== release) throw new Error();
    const valid = details.pairMatch && details.digestMatch !== false;
    return {
      summary: row('version', valid && details.processesMatched === units.length, details),
      files: valid ? manifest.files : undefined,
    };
  } catch {
    return { summary: row('version', false, { ...details, code: stage }) };
  }
}

async function checkPermissions(io) {
  try {
    const gid = number(await io.run('/usr/bin/id', ['-g', 'wolfari']));
    if (!gid) return false;
    const dirs = [config, config + '/apps', ...units.map((app) => config + '/apps/' + app.name)];
    const files = [config + '/trial-instance.json', ...dirs.slice(2).map((path) => path + '/.env')];
    for (const path of [...dirs, ...files, config + '/.env']) {
      const directory = dirs.includes(path);
      const info = await trusted(io, path, directory);
      const infra = path === config + '/.env';
      if (
        info.gid !== (infra ? 0 : gid) ||
        (info.mode & 0o7777) !== (infra ? 0o600 : directory ? 0o750 : 0o640)
      )
        return false;
    }
    return true;
  } catch {
    return false;
  }
}

async function marker(io) {
  try {
    const path = config + '/trial-instance.json';
    await trusted(io, config, true);
    if ((await trusted(io, path)).size > 4096) return false;
    const data = JSON.parse(await io.read(path));
    return (
      data.profile === 'single-host-production' &&
      data.project === 'wolfari-production' &&
      data.origin === 'https://wolfari.thepiece.io.vn'
    );
  } catch {
    return false;
  }
}

async function releaseCheck(io, release, files, full) {
  const check = full ? 'readiness' : 'configuration';
  const script = full ? 'production-readiness.mjs' : 'trial.mjs';
  const target = 'Wolfari-backend/scripts/' + script;
  try {
    if (!files || !digestPattern.test(files[target])) return failed(check, 'NO_VERIFIED_RELEASE');
    await trusted(io, release + '/Wolfari-backend', true);
    await trusted(io, release + '/Wolfari-backend/scripts', true);
    const path = release + '/' + target;
    await trusted(io, path);
    if (
      createHash('sha256')
        .update(await io.read(path))
        .digest('hex') !== files[target]
    )
      return failed(check, 'SCRIPT_MISMATCH');
    if ((await io.realpath(current)) !== release) return failed(check, 'CURRENT_CHANGED');
    const output = await io.run(
      process.execPath,
      full ? [path] : [path, 'check'],
      full ? 120000 : 20000,
    );
    const sentinel = full
      ? 'PASS local VPS release checks. Verify public HTTPS and enabled providers separately.'
      : 'PASS single-host-production config, paired secrets and migration checksums. Registration: ';
    return output.split('\n').some((line) => (full ? line === sentinel : line.startsWith(sentinel)))
      ? row(check, true)
      : failed(check, 'NO_COMPLETION_EVIDENCE');
  } catch {
    return failed(check, 'CHECK_FAILED_OR_UNAVAILABLE');
  }
}

async function doctor(io, full) {
  const states = await Promise.all(units.map((app) => service(io, app.unit, true)));
  const { summary, files } = await version(io, undefined, states);
  const safe = await marker(io);
  const permissions = await checkPermissions(io);
  const rows = [
    summary,
    row('production-marker', safe),
    row('config-permissions', permissions),
    ...states.map((state) => ({ ...state, ok: state.ok && state.launch === true })),
  ];
  if (!safe || !permissions) return [...rows, failed('configuration-and-health', 'UNSAFE_CONFIG')];
  const check = await releaseCheck(io, summary.release, files, false);
  rows.push(check, ...(await health(io)));
  if (full)
    rows.push(
      check.ok
        ? await releaseCheck(io, summary.release, files, true)
        : failed('readiness', 'CONFIG_FAILED'),
    );
  return rows;
}

// Free-form text and even syntactically plausible identifiers may contain secrets.
const codes = new Set([
  'INTERNAL_ERROR',
  'INTERNAL',
  'UNKNOWN',
  'UNAVAILABLE',
  'INVALID_ARGUMENT',
  'PERMISSION_DENIED',
  'UNAUTHENTICATED',
  'NOT_FOUND',
  'RESOURCE_NOT_FOUND',
  'RESOURCE_EXHAUSTED',
  'DEADLINE_EXCEEDED',
  'VALIDATION_FAILED',
  'UNAUTHORIZED',
  'FORBIDDEN',
  'BAD_REQUEST',
  'SERVICE_UNAVAILABLE',
  'GATEWAY_TIMEOUT',
  'TOO_MANY_REQUESTS',
  'RATE_LIMITED',
  'HEALTH_FAILED',
  'ECONNREFUSED',
  'ETIMEDOUT',
  'ECONNRESET',
  'EADDRINUSE',
  'ENOTFOUND',
  'EACCES',
  'ENOENT',
]);
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function logEntry(line, selected, errors) {
  let record;
  try {
    record = JSON.parse(line);
  } catch {
    return;
  }
  const app = selected.find((item) => item.unit === record?._SYSTEMD_UNIT);
  if (
    !app ||
    typeof record.__REALTIME_TIMESTAMP !== 'string' ||
    !/^\d{16}$/.test(record.__REALTIME_TIMESTAMP)
  )
    return;
  let body;
  try {
    body = JSON.parse(record.MESSAGE);
  } catch {
    /* Unstructured message is never displayed. */
  }
  const level = choice(body?.level, ['info', 'warn', 'error', 'fatal', 'debug', 'verbose']);
  const error = level === 'error' || level === 'fatal' || /^[0-3]$/.test(record.PRIORITY);
  if (errors && !error) return;
  const details = {
    timestamp: new Date(Number(BigInt(record.__REALTIME_TIMESTAMP) / 1000n)).toISOString(),
    level: error && level !== 'fatal' ? 'error' : level,
  };
  const code = [body?.code, body?.error_code, body?.message?.code, body?.message].find((key) =>
    codes.has(key),
  );
  if (code || error) details.code = code ?? 'UNCLASSIFIED';
  const id = [body?.correlation_id, body?.request_id, body?.requestId].find(
    (value) => typeof value === 'string' && uuid.test(value),
  );
  if (id) details.requestId = id;
  return row(app.name, true, details);
}

function logFilter(args) {
  const [since, level] = args[0] === '--since' ? [args[1], args[3]] : ['15m', args[1]];
  if (
    !['15m', '1h', '24h'].includes(since) ||
    (level !== undefined && !['info', 'warn', 'error', 'fatal'].includes(level))
  )
    return;
  const expected = [
    ...(args[0] === '--since' ? ['--since', since] : []),
    ...(level ? ['--level', level] : []),
  ];
  if (args.length === expected.length && args.every((arg, i) => arg === expected[i]))
    return { since, level };
}

async function logs(io, app, { since = '15m', level } = {}) {
  const selected = app ? [app] : units;
  try {
    const output = await io.run('/usr/bin/journalctl', [
      '--no-pager',
      '--since=-' + (since === '15m' ? '15min' : since),
      '--lines=50',
      '--output=json',
      '--output-fields=_SYSTEMD_UNIT,PRIORITY,MESSAGE',
      ...selected.map((item) => '--unit=' + item.unit),
    ]);
    const rows = output
      .split('\n')
      .slice(-50)
      .map((line) => logEntry(line, selected, !app))
      .filter((row) => row && (!level || row.level === level));
    return rows.length
      ? rows
      : [row(app ? 'logs' : 'errors', true, { code: 'NO_MATCHING_RECORDS_IN_SAMPLE' })];
  } catch {
    return [failed('journal', 'JOURNAL_UNAVAILABLE')];
  }
}

function disk(io) {
  return Promise.all(
    ['/srv/wolfari', '/var/lib/docker', '/var/log', '/var/backups/wolfari'].map(async (path) => {
      try {
        const fs = await io.statfs(path, { bigint: true });
        return row(path, fs.bavail > 0n && fs.ffree > 0n, {
          availableMiB: String((fs.bavail * fs.bsize) / 1048576n),
          totalMiB: String((fs.blocks * fs.bsize) / 1048576n),
          inodesFree: String(fs.ffree),
          inodesTotal: String(fs.files),
        });
      } catch {
        return failed(path, 'FILESYSTEM_UNAVAILABLE');
      }
    }),
  );
}

async function restart(io, app) {
  const before = await service(io, app.unit, true);
  if (!before.launch || !(await marker(io))) return [failed(app.name, 'UNSAFE_UNIT_OR_MARKER')];
  try {
    await io.run(
      '/usr/bin/flock',
      [
        '--nonblock',
        '--no-fork',
        '/run/lock/wolfari-release.lock',
        systemctl,
        '--no-ask-password',
        'restart',
        app.unit,
      ],
      45000,
    );
  } catch {
    return [failed(app.name, 'RESTART_BUSY_FAILED_OR_TIMEOUT')];
  }
  let checks;
  for (let attempt = 0; attempt < 5; attempt++) {
    if (attempt) await io.wait(5000);
    const state = await service(io, app.unit);
    const healthRows = await health(io, [app]);
    checks = [state, ...healthRows];
    if (good(checks) && state.pid !== before.pid) return checks;
  }
  return [...checks, failed(app.name, 'POST_RESTART_CHECK_FAILED')];
}

const diagnosticCommands = [
  'readiness',
  'features',
  'backup status',
  'releases',
  'migrations',
  'rollback plan',
];

async function diagnostics(io, command) {
  try {
    if (!(await marker(io))) throw new Error();
    if (command === 'backup status') return await backupStatus(io);
    const active = await version(io);
    if (!active.summary.ok || !active.files) throw new Error();
    const checks = async () => {
      if (command === 'migrations') return migrations(io, active);
      if (command === 'releases' || command === 'rollback plan')
        return releaseList(io, active, command === 'rollback plan');
      if (!(await checkPermissions(io))) throw new Error();
      if (command === 'features') return features(io, active);
      const [full, runtime, trip, finance, backup, flags, mounts] = await Promise.all([
        doctor(io, true),
        status(io),
        outbox(io, 'trip'),
        outbox(io, 'finance'),
        backupStatus(io),
        features(io, active),
        disk(io),
      ]);
      const summarize = (key, rows) => row(key, good(rows), { code: good(rows) ? 'OK' : 'FAILED' });
      const filesystems = mounts.slice(0, 3);
      const space =
        good(filesystems) &&
        filesystems.every(
          (m) =>
            Number(m.availableMiB) > Number(m.totalMiB) * 0.1 &&
            Number(m.inodesFree) > Number(m.inodesTotal) * 0.1,
        );
      return [
        summarize('doctor-full', full),
        summarize('runtime', runtime),
        trip,
        finance,
        ...backup,
        summarize('features', flags),
        row('disk', space, {
          code: space ? 'OK' : good(filesystems) ? 'LOW_SPACE' : 'UNAVAILABLE',
        }),
      ];
    };
    const rows = await checks();
    if ((await io.realpath(current)) !== active.summary.release) throw new Error();
    return rows;
  } catch {
    return [failed('diagnostics', 'UNAVAILABLE')];
  }
}

export async function runOps(argv, io = host) {
  const [command, ...args] = argv;
  const json =
    [
      'status',
      'health',
      'version',
      'readiness',
      'features',
      'backup',
      'releases',
      'migrations',
      'rollback',
    ].includes(command) && args.at(-1) === '--json';
  if (json) args.pop();
  const app = units.find((item) => item.alias === args[0]);
  let rows;
  const request = [command, ...args].join(' ');
  if (command === '--help' && !args.length) return { exit: 0, output: help };
  if (command === 'status' && !args.length) rows = await status(io);
  else if (command === 'health' && !args.length) rows = await health(io);
  else if (
    command === 'version' &&
    (!args.length ||
      (args.length === 2 && args[0] === '--expect-digest' && digestPattern.test(args[1])))
  )
    rows = [(await version(io, args[1])).summary];
  else if (command === 'doctor' && (!args.length || (args.length === 1 && args[0] === '--full')))
    rows = await doctor(io, !!args.length);
  else if (command === 'disk' && !args.length) rows = await disk(io);
  else if (
    diagnosticCommands.includes(request) &&
    [command, ...args].every((arg) => /^[a-z]+$/.test(arg))
  )
    rows = await diagnostics(io, request);
  else if (command === 'logs' && app && logFilter(args.slice(1)))
    rows = await logs(io, app, logFilter(args.slice(1)));
  else if (command === 'errors' && !args.length) rows = await logs(io);
  else if (command === 'restart' && app && args.length === 2 && args[1] === '--execute')
    rows = await restart(io, app);
  else
    return { exit: 2, output: 'Invalid command or missing confirmation. See wolfari-ops --help.' };
  const ok = good(rows);
  const output = json
    ? JSON.stringify({ ok, results: rows })
    : rows
        .map(({ check, ok, ...details }) =>
          [
            command === 'logs' || command === 'errors' ? (ok ? 'LOG' : 'FAIL') : ok ? 'OK' : 'FAIL',
            check,
            ...Object.entries(details).map(([key, value]) => key + '=' + value),
          ].join(' '),
        )
        .join('\n');
  return { exit: ok ? 0 : 1, output };
}

if (isEntrypoint(import.meta)) {
  try {
    const { exit, output } = await runOps(process.argv.slice(2));
    console.log(output);
    process.exitCode = exit;
  } catch {
    console.error('Operation unavailable. Check local permissions and installation.');
    process.exitCode = 1;
  }
}
