import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runCli } from './wolfari-cli.mjs';
import { apps } from './config.mjs';
import { healthEndpoints } from './trial-health.mjs';
import { backendRepo, webRepo, ReleaseError } from './release-candidate.mjs';
import { publish, sameCandidate } from './release-ops.mjs';
import { discoverRelease } from './release-discovery.mjs';
import { compareContract } from './release-config.mjs';
import { opsCommand } from './release-admin.mjs';

const canary = 'MOCK_PRIVATE_TOKEN';
const pair = { backend: 'a'.repeat(40), web: 'b'.repeat(40) };
const candidate = {
  ...pair,
  digest: 'c'.repeat(64),
  artifactDigest: 'd'.repeat(64),
  runId: '12',
  artifactId: '15',
  attempt: 1,
};
const names = apps.map((app) => app.name);
const units = names.map((name) => 'wolfari@' + name + '.service');
const endpoints = names.flatMap((name) =>
  healthEndpoints(name).map((endpoint) => name + '/' + endpoint),
);
const health = endpoints.map((check) => ({ check, ok: true, code: 'OK' }));
const statuses = [
  ...units,
  'wolfari-infra.service',
  'caddy.service',
  'wolfari-production-postgres-1',
  'wolfari-production-rabbitmq-1',
  'wolfari-production-minio-1',
  'wolfari-routing-driving-1',
];
const json = (results, ok = true) => ({
  status: ok ? 0 : 1,
  stdout: JSON.stringify({ ok, results }),
});
const receipt = (active = pair) =>
  json([
    {
      ...active,
      check: 'version',
      ok: true,
      prepared: candidate.digest,
      pairMatch: true,
      release:
        '/srv/wolfari/releases/' + active.backend.slice(0, 12) + '-' + active.web.slice(0, 12),
      processesMatched: 7,
      digestMatch: true,
    },
  ]);

function fixture() {
  const logs = [],
    events = [],
    urls = [];
  const io = {
    log: (line) => logs.push(line),
    interactive: true,
    open: (url) => urls.push(url),
    mainSha: (repo) => (repo === backendRepo ? pair.backend : pair.web),
    discoverRelease: ({ wait }) => {
      events.push(wait ? 'poll' : 'lookup');
      return { ...pair, status: 'READY', candidate };
    },
    runRelease: ({ publish, onReview }) => {
      events.push(publish ? 'publish' : 'plan');
      if (publish) {
        onReview('89');
        return { deployId: '89', closed: true };
      }
    },
    readOps(args) {
      events.push(opsCommand(args));
      switch (args[0]) {
        case 'version':
          return receipt();
        case 'status':
          return json(statuses.map((check) => ({ check, ok: true })));
        case 'health':
          return json(health);
        case 'doctor':
          return {
            status: 0,
            stdout: [
              'version',
              'production-marker',
              'config-permissions',
              ...units,
              'configuration',
              ...endpoints,
            ]
              .map((x) => 'OK ' + x)
              .join('\n'),
          };
        case 'errors':
          return {
            status: 0,
            stdout:
              'LOG identity-service timestamp=2026-01-01T00:00:00.000Z level=error code=INTERNAL body=' +
              canary,
          };
        case 'logs':
          return { status: 0, stdout: 'LOG logs code=NO_MATCHING_RECORDS_IN_SAMPLE' };
        default:
          throw Error(canary);
      }
    },
  };
  const run = async (...args) => {
    const code = await runCli(args, io);
    assert.ok(![...logs, ...urls].join(' ').includes(canary));
    return code;
  };
  return { logs, events, urls, io, run };
}

test('help, invalid commands, injections, unsupported flags and missing TTY never reach discovery', async () => {
  const { io, run, events } = fixture();
  for (const args of [[], ['--help']]) assert.equal(await run(...args), 0);
  for (const args of [
    ['--help', 'deploy'],
    ['DEPLOY'],
    ['logs'],
    ['logs', 'identity;ls'],
    ['logs', '$(whoami)'],
    ['logs', 'identity', 'trip'],
    ['logs', 'unknown'],
    ['restart'],
    ['errors', '--full'],
    ['doctor', '--full'],
    ['deploy', '--force'],
    ['deploy', '--yes'],
    ['deploy', '--run-id', '12'],
    ['plan', '--no-browser'],
    ['secret', 'apply'],
  ])
    assert.equal(await run(...args), 2);
  io.interactive = false;
  assert.equal(await run('deploy'), 1);
  assert.deepEqual(events, []);
});

test('all seven read paths, both forms of each service and log bounds perform no writes', async () => {
  const { events, urls, logs, run } = fixture();
  for (const command of ['plan', 'version', 'health', 'status', 'doctor', 'errors'])
    assert.equal(await run(command), 0);
  for (const app of apps) {
    const alias = app.service ?? (app.name === 'api-gateway' ? 'gateway' : 'export');
    for (const name of [alias, app.name]) {
      assert.equal(await run('logs', name), 0);
      assert.equal(events.at(-1), opsCommand(['logs', alias]));
    }
  }
  assert.ok(!events.includes('publish') && !events.includes('poll'));
  assert.deepEqual(urls, []);
  assert.ok(logs.includes('status 13/13') && logs.includes('health 14/14'));
  assert.match(logs.join(' '), /15 minutes.*50 journal records/);
  assert.ok(events.includes(opsCommand(['doctor'])));
});

test('version reports both heads, one changed, both changed, matched or unavailable', async () => {
  for (const [b, w, expected] of [
    [false, false, 'UP_TO_DATE'],
    [true, false, 'BACKEND_CHANGED'],
    [false, true, 'WEB_CHANGED'],
    [true, true, 'BOTH_CHANGED'],
  ]) {
    const { io, run, logs } = fixture();
    io.mainSha = (repo) =>
      repo === webRepo ? (w ? 'e'.repeat(40) : pair.web) : b ? 'f'.repeat(40) : pair.backend;
    assert.equal(await run('version'), 0);
    assert.ok(logs.includes(expected));
  }
  const { io, run, logs } = fixture();
  io.mainSha = () => {
    throw Error(canary);
  };
  assert.equal(await run('version'), 1);
  assert.ok(logs.includes('UNKNOWN'));
});

test('empty, truncated, injected, failed and contradictory SSH evidence never passes', async () => {
  for (const [command, response] of [
    ['health', json(health.slice(1))],
    ['health', json([...health.slice(1), health[1]])],
    ['health', json([{ ...health[0], code: 'UNHEALTHY' }, ...health.slice(1)])],
    ['status', json([{ check: canary, ok: true }])],
    ['status', json([{ check: statuses[0], ok: false }])],
    ['version', json([{ check: 'version', ok: true }])],
    ['version', { status: 0, stdout: canary }],
    ['doctor', { status: 0, stdout: 'OK ' + canary }],
    ['errors', { status: 1, stdout: canary }],
    ['errors', { status: 0, stdout: 'LOG logs code=NO_MATCHING_RECORDS_IN_SAMPLE' }],
    ['errors', { status: 0, stdout: 'ok\n'.repeat(51) }],
    ['doctor', { status: 0, stdout: '' }],
    [
      'logs',
      { status: 0, stdout: 'LOG finance-service timestamp=2026-01-01T00:00:00.000Z level=info' },
    ],
  ]) {
    const { io, run } = fixture();
    io.readOps = () => response;
    assert.equal(await run(...(command === 'logs' ? ['logs', 'identity'] : [command])), 1);
  }
});

test('missing package, bad CI, busy, expired auth, rate limit and changed pin stop before publish', async () => {
  for (const status of ['FAILED', 'PENDING', 'MISSING', 'UP_TO_DATE']) {
    const { io, run, events } = fixture();
    io.discoverRelease = () => ({ status });
    assert.equal(await run('deploy'), status === 'UP_TO_DATE' ? 0 : 1);
    assert.deepEqual(events, []);
  }
  for (const failure of [
    '403',
    'gh auth expired',
    'API rate limit',
    'host key changed',
    'SSH timeout',
    'another session',
  ]) {
    const { io, run, events } = fixture();
    io.discoverRelease = () => {
      throw Error(failure + canary);
    };
    assert.equal(await run('deploy'), 1);
    assert.deepEqual(events, []);
  }
  for (const change of [
    { attempt: 2 },
    { web: '1'.repeat(40) },
    { artifactId: '17' },
    { digest: 'd'.repeat(64) },
  ]) {
    const { io, run, urls } = fixture();
    io.runRelease = ({ candidate: pin }) => sameCandidate(pin, { ...candidate, ...change });
    assert.equal(await run('deploy'), 1);
    assert.deepEqual(urls, []);
  }
});

test('approval links are built from a distinct numeric promote ID, browser failures are nonfatal', async () => {
  const url = 'https://github.com/' + backendRepo + '/actions/runs/89';
  for (const mode of ['open', 'fail', 'disabled']) {
    const { io, urls, logs, run } = fixture();
    if (mode === 'fail')
      io.open = () => {
        throw Error(canary);
      };
    assert.equal(await run('deploy', ...(mode === 'disabled' ? ['--no-browser'] : [])), 0);
    assert.deepEqual(urls, mode === 'open' ? [url] : []);
    assert.ok(logs.some((line) => line.endsWith(url)));
    assert.ok(logs.includes('health 14/14'));
  }
  for (const id of [
    '0',
    candidate.runId,
    '-1',
    '89\n',
    'https://example.invalid/',
    '89?token=' + canary,
    '9007199254740992',
  ]) {
    const { io, urls, run } = fixture();
    io.runRelease = ({ onReview }) => onReview(id);
    assert.equal(await run('deploy'), 1);
    assert.deepEqual(urls, []);
  }
});

test('no automatic retry after cancellation, refusal, Ctrl+C, uncertain closure or incomplete live checks', async () => {
  for (const fault of [
    'cancel',
    'reject',
    'interrupt',
    'timeout',
    'closure',
    'missing id',
    'changed id',
    'health',
    'receipt',
    'duplicate review',
  ]) {
    const { io, urls, logs, run } = fixture();
    let calls = 0;
    io.runRelease = ({ onReview }) => {
      calls++;
      if (fault === 'cancel') throw new ReleaseError('Canceled before publish.');
      if (fault !== 'missing id') onReview('89');
      if (fault === 'duplicate review') onReview('89');
      if (['reject', 'interrupt', 'timeout'].includes(fault)) throw Error(canary);
      return { deployId: fault === 'changed id' ? '90' : '89', closed: fault !== 'closure' };
    };
    const read = io.readOps;
    io.readOps = (args) =>
      fault === 'health' && args[0] === 'health'
        ? json(health.slice(1))
        : fault === 'receipt'
          ? receipt({ ...pair, web: 'f'.repeat(40) })
          : read(args);
    assert.equal(await run('deploy'), 1);
    assert.equal(calls, 1);
    assert.ok(urls.length <= 1);
    assert.ok(!logs.some((line) => line.startsWith('Verified active')));
  }
});

// Exercise P0 discovery, dispatch binding, review callback and revocation together.
// Only the I/O and the interactive operator boundary are simulated.
for (const change of ['web', 'backend', 'both']) {
  test(
    'paired rollout fixture: ' + change + ' change waits for package, gates config and closes P0',
    async () => {
      const active = {
        backend: change === 'web' ? pair.backend : 'e'.repeat(40),
        web: change === 'backend' ? pair.web : 'f'.repeat(40),
      };
      const { io, run, events, urls } = fixture();
      let waited = 0,
        priorReads = 0;
      io.discoverRelease = (options) =>
        discoverRelease(options, {
          api: () => ({ id: 7, type: 'User' }),
          idleWindow: () => {},
          readOps: () => {
            priorReads++;
            return receipt(active);
          },
          mainSha: io.mainSha,
          checkCI: () => ({ status: 'success' }),
          running: () => !waited,
          now: () => waited,
          sleep: (ms) => {
            waited += ms;
          },
          selectArtifact: () => ({ candidate }),
        });
      const vars = { DEPLOY_ENABLED: 'false' };
      const state = { ...candidate, actor: 7, grant: false, session: '1'.repeat(32) };
      const repo = { id: 20, full_name: backendRepo };
      let tick = 0;
      io.runRelease = async ({ candidate: pin, publish: execute, onReview, log }) => {
        assert.ok(execute);
        sameCandidate(pin, candidate);
        events.push('operator');
        await publish(state, pin, {
          api(path) {
            if (path.endsWith('/variables?per_page=100')) {
              const variables = Object.entries(vars).map(([name, value]) => ({ name, value }));
              return { variables, total_count: variables.length };
            }
            if (path.endsWith('/runs?per_page=1')) return { workflow_runs: [{ run_number: 3 }] };
            if (path.endsWith('/pending_deployments'))
              return [{ environment: { name: 'production' }, reviewers: [{}] }];
            if (path.endsWith('/workflows/paired-release.yml'))
              return { id: 5, state: 'active', path: '.github/workflows/paired-release.yml' };
            if (path.endsWith('/runs/89'))
              return {
                repository: repo,
                head_repository: repo,
                id: 89,
                workflow_id: 5,
                path: '.github/workflows/paired-release.yml',
                head_branch: 'main',
                head_sha: pair.backend,
                event: 'workflow_dispatch',
                run_attempt: 1,
                run_number: 4,
                actor: { id: 7 },
                display_title: 'Promote ' + state.session + ' / 12 / 15',
                status: tick === 1 ? 'waiting' : 'completed',
                conclusion: 'success',
              };
            throw Error('unexpected API');
          },
          write(method, path, body) {
            assert.ok(!path.includes('pending_deployments'));
            if (path.endsWith('/dispatches')) {
              assert.equal(body.inputs.deploy, true);
              assert.equal(body.inputs.candidate_run_id, '12');
              events.push('dispatch');
              return { workflow_run_id: 89 };
            }
            if (method === 'DELETE') delete vars.DEPLOY_SESSION;
            else vars[body.name] = body.value;
          },
          verify: () => {
            const values = ['OPTIONAL=\nKEY=1\n', '# comment\nKEY=1\nOPTIONAL=\n'];
            const before = new Map([['.env.example', 'old']]),
              after = new Map([['.env.example', 'new']]);
            assert.deepEqual(
              compareContract(
                before,
                after,
                ['.env.example'],
                (id) => values[id === 'old' ? 0 : 1],
              ),
              [],
            );
            events.push('audit');
          },
          host: (operation) => {
            events.push(operation);
            return { closed: true };
          },
          runs: () => [],
          journal: () => {},
          remove: () => events.push('clear'),
          now: () => tick * 60000,
          wait: () => {
            tick++;
          },
          log,
          onReview: (id) => {
            events.push('review');
            onReview(id);
          },
        });
        return { closed: true, deployId: state.deployId };
      };
      assert.equal(await run('deploy'), 0);
      assert.equal(priorReads, 1);
      assert.equal(waited, 15000);
      assert.deepEqual(events.slice(0, 8), [
        'operator',
        'audit',
        'dispatch',
        'audit',
        'open',
        'review',
        'close',
        'clear',
      ]);
      assert.deepEqual(vars, { DEPLOY_ENABLED: 'false' });
      assert.equal(urls.length, 1);
    },
  );
}
test('P0 verification rejects required config drift before writing or opening production', async () => {
  for (const cause of ['missing required setting', 'candidate main changed', 'Ctrl+C']) {
    const { io, events, run, urls } = fixture();
    io.runRelease = async ({ candidate: pin, onReview, log }) => {
      const state = { ...pin, actor: 7, grant: false, session: '1'.repeat(32) };
      await publish(state, pin, {
        api: () => {
          throw Error('unexpected read after failure');
        },
        verify: () => {
          if (cause === 'missing required setting') {
            const changed = compareContract(
              new Map([['.env.example', 'old']]),
              new Map([['.env.example', 'new']]),
              ['.env.example'],
              (id) => (id === 'old' ? 'KEY=1\n' : 'KEY=1\nNEW_REQUIRED=\n'),
            );
            assert.deepEqual(changed, ['.env.example']);
          }
          events.push('blocked');
          throw new ReleaseError(cause);
        },
        write: () => events.push('write'),
        host: () => events.push('host'),
        journal: () => events.push('journal'),
        onReview,
        log,
      });
    };
    assert.equal(await run('deploy'), 1);
    assert.deepEqual(events, ['poll', 'blocked']);
    assert.deepEqual(urls, []);
  }
});

test('ops diagnostics use a finite SSH vocabulary, with no path to restart or backup creation', async () => {
  for (const args of [
    ['readiness'],
    ['features'],
    ['backup', 'status'],
    ['releases'],
    ['migrations'],
    ['rollback', 'plan'],
  ]) {
    const { run, io, events } = fixture();
    io.readOps = (args) => {
      events.push(opsCommand(args));
      return json(
        [{ check: 'diagnostics', ok: false, code: 'UNAVAILABLE', secret: canary }],
        false,
      );
    };
    assert.equal(await run(...args), 1);
    assert.deepEqual(events, ['sudo -n /usr/local/sbin/wolfari-ops ' + args.join(' ') + ' --json']);
  }
  for (const params of [
    ['--level', 'fatal'],
    ['--since', '24h'],
    ['--since', '1h', '--level', 'error'],
  ]) {
    const { run, events } = fixture();
    assert.equal(await run('logs', 'trip', ...params), 0);
    assert.equal(
      events.at(-1),
      'sudo -n /usr/local/sbin/wolfari-ops logs trip ' + params.join(' '),
    );
  }
  for (const args of [
    ['readiness', '--json'],
    ['backup', 'status', '--force'],
    ['rollback', 'execute'],
    ['rollback plan'],
    ['logs', 'trip', '--level', 'info', '--since', '1h'],
    ['logs', 'trip', '--since', '24h;id'],
    ['logs', 'trip', '--level', 'verbose'],
    ['logs', 'trip', '--since', '1h', '--level', 'fatal', '--all'],
    ['releases', 'more'],
    ['migrations', 'apply'],
  ]) {
    const { run, events } = fixture();
    assert.equal(await run(...args), 2);
    assert.deepEqual(events, []);
  }
  for (const args of [
    ['backup', 'create'],
    ['backup', 'create', '--json'],
    ['backup', 'status', '--force'],
    ['rollback', 'execute', '--json'],
    ['releases', '--json', '--json'],
    ['logs', 'identity', '--since', '0'],
    ['logs', 'identity', '--since', '1h', '--level', 'debug'],
    ['logs', 'identity', '--level', 'warn&&id'],
  ])
    assert.throws(() => opsCommand(args));
});

test('diagnostic parser refuses incomplete data, bad types and ambiguous rollback evidence', async () => {
  const current = { check: 'abcdef123456-123456abcdef', ok: true, code: 'CURRENT' };
  const service = {
    check: 'backup-setup',
    ok: true,
    code: 'OK',
    serviceReady: true,
    timerEnabled: true,
  };
  const local = {
    check: 'backup-local',
    ok: true,
    code: 'OK',
    ageHours: 1,
    confirmedOffsite: false,
    restoreVerified: false,
  };
  for (const [command, rows] of [
    ['releases', [current, current]],
    ['releases', [{ ...current, check: canary }]],
    ['releases', [{ ...current, code: canary }]],
    ['rollback plan', [current, { check: 'rollback', ok: true, code: 'REVIEW_REQUIRED' }]],
    ['backup status', [service]],
    ['backup status', [service, { ...local, ageHours: 40 }]],
    [
      'backup status',
      [
        { ...service, policy: 'SCHEDULED' },
        { ...local, ageHours: 36 },
      ],
    ],
    ['backup status', [{ ...service, policy: canary }, local]],
    ['backup status', [{ ...service, policy: 'MANUAL' }, local]],
    [
      'backup status',
      [{ ...service, policy: 'MANUAL', timerEnabled: false, serviceReady: false }, local],
    ],
    [
      'backup status',
      [
        { ...service, policy: 'MANUAL', timerEnabled: false },
        { ...local, ageHours: -1 },
      ],
    ],
    ['backup status', [service, { ...local, restoreVerified: true }]],
    ['readiness', [{ check: 'runtime', ok: true, code: 'OK' }]],
    ['features', [{ check: 'DSS_CAPABILITIES_ENABLED', ok: true, code: 'DISABLED' }]],
    ['migrations', [{ check: 'migrations-trip', ok: true, code: 'OK', expected: 26, applied: 25 }]],
  ]) {
    const { io, run } = fixture();
    io.readOps = () => json(rows);
    assert.equal(await run(...command.split(' ')), 1);
  }
});
