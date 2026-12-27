import { test } from 'node:test';
import assert from 'node:assert/strict';
import { closeWindow, confirmRelease, publish, requestPackage, secrets } from './release-ops.mjs';
import { forwardContract, reviewedWebValidator } from './release-config.mjs';
import { backendRepo, webRepo, clientFingerprint } from './release-candidate.mjs';

function fixture(sequence = ['waiting', 'completed']) {
  const state = {
    backend: 'a'.repeat(40),
    web: 'b'.repeat(40),
    runId: '12',
    artifactId: '43',
    actor: 7,
    number: 5,
    session: 'c'.repeat(32),
    grant: false,
  };
  let now = 0;
  let index = -1;
  const config = { DEPLOY_ENABLED: 'false' };
  const events = [];
  const repo = { full_name: backendRepo, id: 15 };
  const io = {
    api(path) {
      if (path.endsWith('/runs?per_page=1')) return { workflow_runs: [{ run_number: 4 }] };
      if (path.endsWith('/variables?per_page=100')) {
        const variables = Object.entries(config).map(([name, value]) => ({ name, value }));
        return { variables, total_count: variables.length };
      }
      if (path.endsWith('/pending_deployments'))
        return [{ environment: { name: 'production' }, reviewers: [{}] }];
      if (path.endsWith('/workflows/paired-release.yml'))
        return { id: 91, path: '.github/workflows/paired-release.yml', state: 'active' };
      if (path.endsWith('/runs/123'))
        return {
          repository: repo,
          head_repository: repo,
          id: 123,
          run_number: 5,
          run_attempt: io.attempt || 1,
          path: '.github/workflows/paired-release.yml',
          workflow_id: 91,
          head_sha: io.head || state.backend,
          head_branch: 'main',
          actor: { id: 7 },
          event: 'workflow_dispatch',
          display_title: 'Promote ' + state.session + ' / 12 / 43',
          status: sequence[index] || sequence.at(-1),
          conclusion: io.conclusion,
        };
      throw Error('unexpected read');
    },
    write(method, path, body) {
      if (path.endsWith('/dispatches')) {
        assert.equal(config.DEPLOY_ENABLED, 'true');
        assert.deepEqual(body, {
          ref: 'main',
          inputs: {
            deploy: true,
            candidate_run_id: '12',
            candidate_artifact_id: '43',
            session: state.session,
          },
        });
        events.push('dispatch');
        return { workflow_run_id: 123 };
      }
      if (method === 'DELETE') delete config.DEPLOY_SESSION;
      else config[body.name] = body.value;
    },
    conclusion: 'success',
    now: () => now,
    wait: async () => {
      now += 60000;
      index++;
    },
    verify: async () => {},
    runs: () => [],
    host: (op) => {
      events.push(op);
      return { closed: true };
    },
    journal: () => {},
    remove: () => events.push('clear'),
    log: () => {},
  };
  return { state, io, events, config };
}

test('package-only dry run and dispatch use exact Web main and green push workflows', async () => {
  const calls = [];
  const api = (path) => {
    const backend = path.includes(backendRepo);
    const repo = { id: backend ? 1 : 2, full_name: backend ? backendRepo : webRepo };
    const sha = (backend ? 'a' : 'b').repeat(40);
    const workflow = '.github/workflows/' + (backend ? 'contracts.yml' : 'ci.yml');
    if (path.endsWith('/commits/main')) return { sha };
    if (path.endsWith('.yml')) return { id: 3, path: workflow, state: 'active' };
    return {
      workflow_runs: [
        {
          id: 4,
          head_branch: 'main',
          head_sha: sha,
          path: workflow,
          workflow_id: 3,
          repository: repo,
          head_repository: repo,
          status: 'completed',
          conclusion: 'success',
          event: 'push',
        },
      ],
    };
  };
  const write = (method, path, body) => {
    calls.push(body);
    return { workflow_run_id: 321 };
  };
  await requestPackage({ api, write, dry: true });
  assert.equal(calls.length, 0);
  await requestPackage({ api, write });
  assert.deepEqual(calls, [
    { ref: 'main', inputs: { deploy: false, web_sha: 'b'.repeat(40), rebuild: false } },
  ]);
});

test('root approval only after review starts, revoke after success', async () => {
  const { io, state, config, events } = fixture(['queued', 'waiting', 'in_progress', 'completed']);
  await publish(state, {}, io);
  assert.deepEqual(events, ['dispatch', 'open', 'close', 'clear']);
  assert.deepEqual(config, { DEPLOY_ENABLED: 'false' });
});

test('only the exact Web DSS validator pair is reviewed', () => {
  const tree = (oid) => new Map([['src/lib/config.ts', oid]]);
  const a = tree('dcdad4f32f503a346689b0965b2ab0b54ecf073d');
  const b = tree('aa5e91636dbb4316decc8d462a9762f7831a5cd7');
  assert.equal(reviewedWebValidator(a, b), true);
  assert.equal(reviewedWebValidator(b, a), false);
  assert.equal(reviewedWebValidator(a, tree('a'.repeat(40))), false);
});

test('Trip V026 requires separate consent tied to this tar and preserves human review', async () => {
  const { io, state, events } = fixture();
  state.migration = 'TRIP_V026';
  state.digest = '1'.repeat(64);
  await assert.rejects(publish(state, {}, io), /confirmation required/);
  await assert.rejects(
    confirmRelease(state, async () => 'PUBLISH'),
    /migration approval/,
  );
  await assert.rejects(
    confirmRelease(state, async () => 'MIGRATE V026'),
    /before publish/,
  );
  await assert.rejects(publish(state, {}, io), /confirmation required/);
  const replies = ['MIGRATE V026', 'PUBLISH'];
  await confirmRelease(state, async () => replies.shift());
  await assert.rejects(
    publish({ ...state, digest: '2'.repeat(64) }, {}, io),
    /confirmation required/,
  );
  assert.deepEqual(events, []);
  io.onReview = () => events.push('review');
  await publish(state, {}, io);
  assert.deepEqual(events, ['dispatch', 'open-v026', 'review', 'close', 'clear']);
});

for (const [from, to] of [[59, 65], [65, 66], [66, 67]]) test(`${from} to ${to} only opens its own migration window after both confirmations`, async () => {
  const { io, state, events } = fixture();
  state.migration = `FORWARD_${to}`;
  state.digest = '3'.repeat(64);
  await assert.rejects(
    confirmRelease(state, async () => 'MIGRATE V026'),
    /migration approval/,
  );
  await assert.rejects(publish(state, {}, io), /confirmation required/);
  const replies = [`MIGRATE ${from} TO ${to}`, 'PUBLISH'];
  await confirmRelease(state, async () => replies.shift());
  await assert.rejects(
    publish({ ...state, digest: '4'.repeat(64) }, {}, io),
    /confirmation required/,
  );
  assert.deepEqual(events, []);
  io.onReview = () => events.push('review');
  await publish(state, {}, io);
  assert.deepEqual(events, ['dispatch', `open-${to}`, 'review', 'close', 'clear']);
});

test('normal publication still asks only for PUBLISH', async () => {
  const prompts = [];
  await confirmRelease({ migration: null }, async (q) => {
    prompts.push(q);
    return 'PUBLISH';
  });
  assert.equal(prompts.length, 1);
});

test('no other window or active run may be superseded', async () => {
  for (const existing of [{ DEPLOY_SESSION: 'other' }, { DEPLOY_ENABLED: 'true' }, {}]) {
    const { io, state, config, events } = fixture();
    Object.assign(config, existing);
    if (!Object.keys(existing).length) io.runs = () => ['23'];
    await assert.rejects(publish(state, {}, io), /Busy/);
    assert.deepEqual(events, []);
  }
});

test('cancel after grant and review timeout revoke only this session', async () => {
  for (const statuses of [['waiting', 'completed'], ['waiting']]) {
    const { io, state, config, events } = fixture(statuses);
    io.conclusion = 'cancelled';
    await assert.rejects(publish(state, {}, io), /failed or canceled|Timeout/);
    assert.deepEqual(events, ['dispatch', 'open', 'close', 'clear']);
    assert.deepEqual(config, { DEPLOY_ENABLED: 'false' });
  }
});

test('main changes before grant or preflight fails: no grant and switch closed', async () => {
  for (const sequence of [['completed'], ['waiting']]) {
    const { io, state, config, events } = fixture(sequence);
    let reads = 0;
    io.verify = async () => {
      if (++reads > 1) throw Error('Main changed');
    };
    await assert.rejects(publish(state, {}, io), /Main changed|failed or canceled/);
    assert.deepEqual(events, ['dispatch', 'clear']);
    assert.deepEqual(config, { DEPLOY_ENABLED: 'false' });
  }
});

test('lost SSH response is reconciled under the same ownership', async () => {
  const { io, state, config, events } = fixture(['waiting']);
  io.host = (op) => {
    events.push(op);
    if (op === 'open') throw Error('lost response');
    return { closed: true };
  };
  await assert.rejects(publish(state, {}, io), /lost response/);
  assert.deepEqual(events, ['dispatch', 'open', 'close', 'clear']);
  assert.deepEqual(config, { DEPLOY_ENABLED: 'false' });
});

test('busy installer at timeout keeps journal for recovery after terminal run', async () => {
  const sequence = ['waiting', 'in_progress'];
  const { io, state, config, events } = fixture(sequence);
  await assert.rejects(publish(state, {}, io), /not reconciled/);
  assert.deepEqual(events, ['dispatch', 'open']);
  sequence.push('completed');
  await closeWindow(state, io);
  assert.deepEqual(events, ['dispatch', 'open', 'close', 'clear']);
  assert.deepEqual(config, { DEPLOY_ENABLED: 'false' });
});

test('recovery must never remove a foreign session or marker', async () => {
  const { io, state, config, events } = fixture();
  config.DEPLOY_SESSION = 'other';
  state.grant = true;
  await assert.rejects(closeWindow(state, io), /ownership/);
  assert.deepEqual(events, []);
});

test('terminal main change or rerun blocks the grant but never strands the switch', async () => {
  for (const change of [{ head: 'e'.repeat(40) }, { attempt: 2 }]) {
    const { io, state, config, events } = fixture(['completed']);
    Object.assign(io, change);
    await assert.rejects(publish(state, {}, io), /Wrong repository|Unexpected deployment/);
    assert.deepEqual(events, ['dispatch', 'clear']);
    assert.deepEqual(config, { DEPLOY_ENABLED: 'false' });
  }
});

test('missing production secrets and changed Web build settings fail before publish', () => {
  const names = ['DEPLOY_KNOWN_HOSTS'];
  const api = (path) => {
    if (path.endsWith('/secrets?per_page=100')) return { secrets: names.map((name) => ({ name })) };
    if (path.endsWith('/variables?per_page=100'))
      return {
        variables: ['DEPLOY_HOST', 'DEPLOY_USER'].map((name) => ({ name, value: 'configured' })),
      };
    return { value: 'fixture-client' };
  };
  const candidate = { client: clientFingerprint('fixture-client') };
  assert.throws(() => secrets(api, candidate), /Missing production/);
  names.push('DEPLOY_SSH_KEY');
  secrets(api, candidate);
  assert.throws(() => secrets(api, { client: clientFingerprint('old') }), /OAuth/);
});

test('an unowned marker or lost SSH closes GitHub and preserves recovery ownership', async () => {
  const { io, state, config, events } = fixture(['waiting']);
  io.host = (op) => {
    events.push(op);
    if (op === 'close') assert.equal(config.DEPLOY_ENABLED, 'false');
    throw Error(op === 'open' ? 'EXISTING_APPROVAL' : 'NOT_OUR_APPROVAL');
  };
  await assert.rejects(publish(state, {}, io), /not reconciled/);
  assert.equal(config.DEPLOY_ENABLED, 'false');
  assert.ok(config.DEPLOY_SESSION);
  await assert.rejects(closeWindow(state, io), /NOT_OUR_APPROVAL/);
  assert.deepEqual(events, ['dispatch', 'open', 'close', 'close']);
  io.host = () => ({ closed: true });
  await closeWindow(state, io);
  assert.deepEqual(config, { DEPLOY_ENABLED: 'false' });
});

test('a changed configuration in the approval wait cannot open the marker', async () => {
  const { io, state, events, config } = fixture(['waiting']);
  let calls = 0;
  io.verify = () => {
    if (++calls === 2) throw Error('configuration drift');
  };
  await assert.rejects(() => publish(state, {}, io), /configuration drift/);
  assert.deepEqual(events, ['dispatch', 'clear']);
  assert.deepEqual(config, { DEPLOY_ENABLED: 'false' });
});

for (const stage of ['verify', 'journal', 'open', 'enable'])
  test('queued interrupt during ' + stage + ' cannot invite review', async () => {
    const { io, state, events, config } = fixture(['waiting']);
    let stopped = false,
      verified = 0;
    const interrupt = () =>
      setImmediate(() => {
        stopped = true;
      });
    io.interrupted = () => stopped;
    const { host, write } = io;
    io.verify = () => {
      if (++verified === 2 && stage === 'verify') interrupt();
    };
    io.journal = () => {
      if (state.grant && stage === 'journal') interrupt();
    };
    io.host = (op) => {
      if (op === 'open' && stage === 'open') interrupt();
      return host(op);
    };
    io.write = (method, path, body) => {
      if (stage === 'enable' && body?.value === 'true') interrupt();
      return write(method, path, body);
    };
    io.onReview = () => events.push('review');
    await assert.rejects(() => publish(state, {}, io), /Interrupted/);
    assert(!events.includes('review'));
    if (stage === 'enable') assert(!events.includes('dispatch'));
    if (stage !== 'open') assert(!events.includes('open'));
    assert.deepEqual(config, { DEPLOY_ENABLED: 'false' });
  });

test('59 to 65 configuration review rejects other releases, host drift and extra files', () => {
  const host = { migration: 'FORWARD_65', config: { unknown: 0, deprecated: 0 } };
  const old = new Map([
    ['src/features/auth/google-oauth.ts', 'ceae830af6d8b85f5d7be507aa296cd77c40f9dc'],
    ['src/lib/config.ts', 'aa5e91636dbb4316decc8d462a9762f7831a5cd7'],
    ['vite.config.ts', '75bd8f975f5f97f63af68f0b00f2a939f4427847'],
  ]);
  const current = new Map([
    ['src/features/auth/google-oauth.ts', '26510c5799bd74f4c74cd04cb7926742697702f9'],
    ['src/lib/config.ts', 'd4141710d331ab5cb8b6d30888a16c333d77c36b'],
    ['vite.config.ts', 'ef51abed2df4d11bb7fc15417908ac207702eb6b'],
  ]);
  const matches = (active, files = [...current.keys()]) =>
    forwardContract(active, 'web', old, current, files);
  assert.equal(matches(host), true);
  assert.equal(matches({ ...host, migration: null }), false);
  assert.equal(matches({ ...host, config: { unknown: 1, deprecated: 0 } }), false);
  assert.equal(matches(host, [...current.keys(), 'unexpected']), false);
  assert.equal(matches(host, ['src/lib/config.ts', 'vite.config.ts']), false);
  current.set('src/features/auth/google-oauth.ts', '0'.repeat(40));
  assert.equal(matches(host), false);
  current.set('src/features/auth/google-oauth.ts', '26510c5799bd74f4c74cd04cb7926742697702f9');
  current.set('vite.config.ts', '0'.repeat(40));
  assert.equal(matches(host), false);
});

test('66 to 67 permits only the scoped Automation delta, clean host and unchanged Web validators', () => {
  const host = { migration: 'FORWARD_67', config: { unknown: 0, deprecated: 0 } };
  const old = new Map([
    ['apps/automation-service/.env.example', 'c633294bf0d71c419c5a425ddd1230d535cde74c'],
    ['scripts/config.mjs', 'ba821f9dfe409416806702c90f3417a8bf7cf797'],
    ['scripts/trial.mjs', '25099bf27c3e85dbc0d3dc48c109553b6237d89b'],
    ['packages/common/src/production.ts', '5319e598df5ee97969d17593c02a762b3830cac0'],
  ]);
  const next = new Map([
    ['apps/automation-service/.env.example', 'dbaeaeaf7f30469a53a4d71ab25f74d636e87f42'],
    ['scripts/config.mjs', '29e281ca55850570f72815f4145d890891784920'],
    ['scripts/trial.mjs', 'dd1d5b20a0fd0938740b2e3f6c7d21ef97207191'],
    ['packages/common/src/production.ts', '53ba434030bbf3ac6d4d97edcf2be47dae3a3d60'],
  ]);
  const files = [...old.keys()];
  const matches = (active, from = old, to = next, changes = files) =>
    forwardContract(active, 'backend', from, to, changes);
  assert.equal(matches(host), true);
  for (const migration of [null, 'FORWARD_65', 'FORWARD_66', 'FORWARD_68'])
    assert.equal(matches({ ...host, migration }), false);
  for (const config of [undefined, { unknown: 1, deprecated: 0 }, { unknown: 0, deprecated: 1 }])
    assert.equal(matches({ ...host, config }), false);
  for (const file of files) {
    assert.equal(matches(host, new Map(old).set(file, 'a'.repeat(40))), false);
    assert.equal(matches(host, old, new Map(next).set(file, 'b'.repeat(40))), false);
    assert.equal(matches(host, old, next, files.filter((path) => path !== file)), false);
  }
  assert.equal(matches(host, old, next, [...files, 'extra']), false);
  assert.equal(forwardContract(host, 'web', old, next, []), true);
  assert.equal(forwardContract(host, 'web', old, next, ['vite.config.ts']), false);
});
