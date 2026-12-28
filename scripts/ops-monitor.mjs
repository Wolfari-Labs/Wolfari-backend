// Root-owned, read-only systemd probe. Output is restricted to local, fixed alert codes.
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const ops = '/usr/local/sbin/wolfari-ops';
const docker = '/usr/bin/docker';
const emailQuery = `
BEGIN READ ONLY;
SET LOCAL statement_timeout = '4s';
SET LOCAL lock_timeout = '1s';
SELECT EXISTS (SELECT 1 FROM notification_deliveries WHERE channel='EMAIL' AND status='FAILED'),
       EXISTS (SELECT 1 FROM notification_deliveries WHERE channel='EMAIL' AND
          ((status='PENDING' AND next_attempt_at < now() - interval '15 minutes')
           OR (status='SENDING' AND coalesce(claim_until, updated_at) < now() - interval '15 minutes')));
ROLLBACK;
`;
const readiness = new Map([
  ['doctor-full', 'DOCTOR'],
  ['runtime', 'RUNTIME'],
  ['disk', 'DISK'],
  ['trip-outbox', 'TRIP_OUTBOX'],
  ['finance-outbox', 'FINANCE_OUTBOX'],
  ['backup-setup', 'BACKUP_SETUP'],
  ['backup-local', 'BACKUP_LOCAL'],
  ['features', 'FEATURES'],
]);

function execute(file, args, input, timeout = 15000) {
  const result = spawnSync(file, args, {
    input,
    timeout,
    encoding: 'utf8',
    maxBuffer: 256 * 1024,
    killSignal: 'SIGKILL',
    cwd: '/',
    env: { PATH: '/usr/local/bin:/opt/node24/bin:/usr/bin:/bin', LC_ALL: 'C' },
  });
  if (result.error || result.signal || ![0, 1].includes(result.status)) throw new Error();
  return { exit: result.status, text: result.stdout.trim() };
}

function report(result, expected) {
  const { ok, results } = JSON.parse(result.text);
  if (
    !Array.isArray(results) ||
    results.length !== expected ||
    new Set(results.map((row) => row.check)).size !== expected ||
    results.some((row) => typeof row.ok !== 'boolean' || typeof row.check !== 'string') ||
    ok !== results.every((row) => row.ok) ||
    ok !== (result.exit === 0)
  )
    throw new Error();
  return results;
}

const host = { execute, memory: () => readFileSync('/proc/meminfo', 'utf8') };

export function monitor(io = host) {
  const alerts = new Set();
  const warn = (key) => alerts.add(key);
  function check(key, probe) {
    try {
      probe();
    } catch {
      warn(key + '_UNAVAILABLE');
    }
  }
  function read(file, args, input) {
    const result = io.execute(file, args, input);
    if (result.exit !== 0) throw new Error();
    return result.text;
  }

  let trip, finance;
  check('READINESS', () => {
    const rows = report(
      io.execute(ops, ['readiness', '--json'], undefined, 165000),
      readiness.size,
    );
    for (const row of rows) {
      if (!readiness.has(row.check)) throw new Error();
      if (!row.ok) warn(readiness.get(row.check));
    }
    trip = rows.find((r) => r.check === 'trip-outbox').enabled;
    finance = rows.find((r) => r.check === 'finance-outbox').enabled;
    if (typeof trip !== 'boolean' || typeof finance !== 'boolean') throw new Error();
  });
  check('STATUS', () => {
    const rows = report(io.execute(ops, ['status', '--json']), 13);
    if (rows.some((r) => !r.ok)) warn('RUNTIME');
    const units = rows.filter((r) => r.check.endsWith('.service'));
    if (
      units.length !== 9 ||
      units.some((r) => !Number.isSafeInteger(r.restarts) || r.restarts < 0)
    )
      throw new Error();
    if (units.some((r) => r.restarts > 0)) warn('SERVICE_RESTART');
  });
  check('JOURNAL', () => {
    const text = read(ops, ['errors']);
    if (text === 'LOG errors code=NO_MATCHING_RECORDS_IN_SAMPLE') return;
    if (!text.startsWith('LOG ')) throw new Error();
    warn('SERVICE_ERRORS');
  });
  check('MEMORY', () => {
    const memory = io.memory();
    const total = Number(memory.match(/^MemTotal:\s+(\d+) kB$/m)?.[1]);
    const available = Number(memory.match(/^MemAvailable:\s+(\d+) kB$/m)?.[1]);
    if (!(total > 0 && available >= 0 && available <= total)) throw new Error();
    if (available <= total * 0.1) warn('LOW_MEMORY');
  });
  check('EMAIL', () => {
    const flags = read(
      docker,
      [
        'exec',
        '-i',
        'wolfari-production-postgres-1',
        'psql',
        '-X',
        '-qAt',
        '-v',
        'ON_ERROR_STOP=1',
        '-U',
        'automation_app',
        '-d',
        'automation_db',
      ],
      emailQuery,
    );
    if (!/^[tf]\|[tf]$/.test(flags)) throw new Error();
    if (flags[0] === 't') warn('EMAIL_FAILED');
    if (flags[2] === 't') warn('EMAIL_OVERDUE');
  });
  check('RABBIT', () => {
    const list = (what, fields) =>
      read(docker, [
        'exec',
        'wolfari-production-rabbitmq-1',
        'rabbitmqctl',
        '-q',
        what,
        '-p',
        '/',
        ...fields,
        '--timeout',
        '8',
      ])
        .split('\n')
        .map((line) => line.trim().split(/\s+/));
    const queues = list('list_queues', [
      'name',
      'consumers',
      'messages_ready',
      'messages_unacknowledged',
    ]);
    const bindings = list('list_bindings', ['source_name', 'destination_name', 'routing_key']);
    const live = new Set();
    for (const [name, consumers, ready, unacked] of queues) {
      if (!name.startsWith('wolfari.automation.')) continue;
      if (![consumers, ready, unacked].every((v) => /^\d+$/.test(v))) throw new Error();
      if (+consumers > 0) live.add(name);
      if (name.endsWith('.dlq') && +ready + +unacked > 0) warn('RABBIT_DLQ');
      if (+ready >= 100) warn('RABBIT_BACKLOG');
    }
    const required = [
      ['account-email', ['AccountEmailRequested']],
      ['invitations', ['MemberInvited', 'MemberJoined']],
      [
        'price-watch',
        ['MemberLeft', 'MemberRemoved', 'TripArchived', 'TripDeleted', 'TripReopened'],
      ],
    ];
    // Trip sends PlanUpdated independently of whether the receiver is enabled.
    if (trip) required.push(['dresscode-notifications', ['PlanUpdated']]);
    if (finance)
      required.push([
        'finance-notifications',
        [
          'ContributionRequested',
          'ContributionUpdated',
          'HolderHandoverRequested',
          'HolderHandoverUpdated',
          'ClosureRequested',
          'ClosureCancelled',
          'FinanceClosed',
        ],
      ]);
    for (const [queue, keys] of required) {
      const name = 'wolfari.automation.' + queue + '.v1';
      if (!live.has(name)) warn('RABBIT_CONSUMER');
      if (
        keys.some(
          (key) =>
            !bindings.some(
              ([exchange, dest, route]) =>
                exchange === 'wolfari.events.v1' && dest === name && route === key,
            ),
        )
      )
        warn('RABBIT_BINDING');
    }
  });
  return [...alerts].sort();
}

if (import.meta.main) {
  const alerts =
    process.platform === 'linux' && process.getuid() === 0 && process.argv.length === 2
      ? monitor()
      : ['INVALID_HOST'];
  if (alerts.length) {
    console.error('WOLFARI_MONITOR ALERT ' + alerts.join(' '));
    process.exitCode = 1;
  } else console.log('WOLFARI_MONITOR OK');
}
