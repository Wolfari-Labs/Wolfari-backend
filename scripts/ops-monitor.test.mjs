import assert from 'node:assert/strict';
import test from 'node:test';
import { monitor } from './ops-monitor.mjs';

function fixture() {
  const input = {
    readiness: [
      'doctor-full',
      'runtime',
      'trip-outbox',
      'finance-outbox',
      'backup-setup',
      'backup-local',
      'features',
      'disk',
    ].map((check) => ({ check, ok: true, code: 'OK', enabled: check === 'trip-outbox' })),
    status: Array.from({ length: 13 }, (_, i) => ({
      check: i < 9 ? i + '.service' : 'container-' + i,
      ok: true,
      restarts: 0,
    })),
    errors: 'LOG errors code=NO_MATCHING_RECORDS_IN_SAMPLE',
    memory: 'MemTotal: 1000 kB\nMemAvailable: 600 kB\n',
    email: 'f|f',
    queues: [],
    bindings: [],
    calls: [],
  };
  for (const [name, routes] of Object.entries({
    'account-email': ['AccountEmailRequested'],
    invitations: ['MemberInvited', 'MemberJoined'],
    'price-watch': ['MemberLeft', 'MemberRemoved', 'TripArchived', 'TripDeleted', 'TripReopened'],
    'dresscode-notifications': ['PlanUpdated'],
  })) {
    const queue = 'wolfari.automation.' + name + '.v1';
    input.queues.push(queue + '\t1\t0\t0');
    for (const route of routes) input.bindings.push('wolfari.events.v1\t' + queue + '\t' + route);
  }
  const io = {
    memory: () => input.memory,
    execute(file, args, sql) {
      input.calls.push({ file, args, sql });
      if (file === '/usr/local/sbin/wolfari-ops') {
        if (args[0] === 'errors') return { exit: 0, text: input.errors };
        const results = input[args[0]];
        const ok = results.every((r) => r.ok);
        return { exit: ok ? 0 : 1, text: JSON.stringify({ ok, results }) };
      }
      if (args.includes('psql')) return { exit: 0, text: input.email };
      const rows = args.includes('list_queues') ? input.queues : input.bindings;
      return { exit: 0, text: rows.join('\n') };
    },
  };
  return { io, input };
}

test('healthy probe uses only fixed local commands and an aggregate read-only transaction', () => {
  const { io, input } = fixture();
  assert.deepEqual(monitor(io), []);
  assert.deepEqual(
    input.calls.slice(0, 3).map((c) => c.args),
    [['readiness', '--json'], ['status', '--json'], ['errors']],
  );
  assert.equal(input.calls.length, 6);
  assert.ok(
    input.calls.slice(3).every((c) => c.file === '/usr/bin/docker' && c.args[0] === 'exec'),
  );
  const sql = input.calls.find((c) => c.sql).sql;
  assert.match(sql, /BEGIN READ ONLY;[\s\S]+ROLLBACK;/);
  assert.doesNotMatch(
    sql,
    /\b(INSERT|DELETE|UPDATE|private_context|payload|provider_reference|last_error|delivery_key)\b/i,
  );
});

test('exit 1 with complete readiness JSON reports named alerts and missing PlanUpdated route', () => {
  const { io, input } = fixture();
  for (const row of input.readiness.slice(2, 7)) row.ok = false;
  input.queues.pop();
  input.bindings.pop();
  assert.deepEqual(monitor(io), [
    'BACKUP_LOCAL',
    'BACKUP_SETUP',
    'FEATURES',
    'FINANCE_OUTBOX',
    'RABBIT_BINDING',
    'RABBIT_CONSUMER',
    'TRIP_OUTBOX',
  ]);
});

test('Finance routes become mandatory only with the relay enabled', () => {
  const { io, input } = fixture();
  input.readiness[3].enabled = true;
  assert.deepEqual(monitor(io), ['RABBIT_BINDING', 'RABBIT_CONSUMER']);
});

test('uses host policy for manual age while retaining setup and local failure alerts', () => {
  const { io, input } = fixture();
  const setup = input.readiness.find((row) => row.check === 'backup-setup');
  const local = input.readiness.find((row) => row.check === 'backup-local');
  Object.assign(setup, { policy: 'MANUAL', serviceReady: true, timerEnabled: false });
  Object.assign(local, { ageHours: 168, confirmedOffsite: false, restoreVerified: false });
  assert.deepEqual(monitor(io), []);
  for (const code of ['FAILED', 'MISMATCH', 'UNSAFE']) {
    Object.assign(setup, { code, ok: false });
    assert.deepEqual(monitor(io), ['BACKUP_SETUP']);
  }
  Object.assign(setup, { code: 'OK', ok: true });
  delete local.ageHours;
  for (const code of ['MISSING', 'INCOMPLETE', 'UNAVAILABLE']) {
    Object.assign(local, { code, ok: false });
    assert.deepEqual(monitor(io), ['BACKUP_LOCAL']);
  }
});

test('no leak from service logs or unexpected output on multiple errors', () => {
  const { io, input } = fixture();
  input.memory = 'MemTotal: 1000 kB\nMemAvailable: 100 kB';
  input.email = 't|t';
  input.errors = 'LOG gateway level=error requestId=SENSITIVE';
  input.status[3].restarts = 1;
  input.status[4].ok = false;
  input.queues.push('wolfari.automation.account-email.v1.dlq 0 1 0');
  input.queues[0] = 'wolfari.automation.account-email.v1 0 100 0';
  assert.deepEqual(monitor(io), [
    'EMAIL_FAILED',
    'EMAIL_OVERDUE',
    'LOW_MEMORY',
    'RABBIT_BACKLOG',
    'RABBIT_CONSUMER',
    'RABBIT_DLQ',
    'RUNTIME',
    'SERVICE_ERRORS',
    'SERVICE_RESTART',
  ]);
});

test('incomplete evidence cannot report green', () => {
  const { io, input } = fixture();
  input.readiness[0].check = 'sensitive';
  input.status.pop();
  input.email = 'unknown';
  input.memory = 'no memory data';
  input.queues[0] = 'wolfari.automation.account-email.v1 invalid';
  input.errors = '';
  assert.deepEqual(monitor(io), [
    'EMAIL_UNAVAILABLE',
    'JOURNAL_UNAVAILABLE',
    'MEMORY_UNAVAILABLE',
    'RABBIT_UNAVAILABLE',
    'READINESS_UNAVAILABLE',
    'STATUS_UNAVAILABLE',
  ]);
});

test('timeouts and invalid CLI JSON yield fixed error labels only', () => {
  const alerts = monitor({
    memory() {
      throw new Error('secret');
    },
    execute() {
      return { exit: 1, text: 'private error' };
    },
  });
  assert.deepEqual(alerts, [
    'EMAIL_UNAVAILABLE',
    'JOURNAL_UNAVAILABLE',
    'MEMORY_UNAVAILABLE',
    'RABBIT_UNAVAILABLE',
    'READINESS_UNAVAILABLE',
    'STATUS_UNAVAILABLE',
  ]);
});
