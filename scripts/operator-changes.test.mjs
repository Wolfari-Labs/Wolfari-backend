import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runCli } from './wolfari-cli.mjs';
import { backendRepo } from './release-candidate.mjs';
import { schemaPaths } from './env-audit.mjs';
import { compareSettings } from './operator-changes.mjs';
import { opsCommand } from './release-admin.mjs';

const a = 'a'.repeat(40),
  b = 'b'.repeat(40),
  c = 'c'.repeat(40),
  digest = 'd'.repeat(64);
const canary = 'DO_NOT_ECHO_THIS_VALUE';
const receipt = (prepared = digest) => ({
  status: 0,
  stdout: JSON.stringify({
    ok: true,
    results: [
      {
        ok: true,
        check: 'version',
        pairMatch: true,
        processesMatched: 7,
        backend: a,
        web: b,
        prepared,
        release: '/srv/wolfari/releases/' + a.slice(0, 12) + '-' + b.slice(0, 12),
      },
    ],
  }),
});
function fixture() {
  const logs = [],
    calls = [];
  const io = {
    interactive: true,
    idleWindow: () => calls.push('idle'),
    log: (l) => logs.push(l),
    readOps: (args) => {
      calls.push(opsCommand(args));
      if (args[0] === 'version') return receipt();
      assert.deepEqual(args, ['backup', 'status', '--json']);
      return {
        status: 1,
        stdout: JSON.stringify({
          ok: false,
          results: [
            {
              check: 'backup-setup',
              ok: false,
              code: 'DISABLED',
              serviceReady: true,
              timerEnabled: false,
            },
            {
              check: 'backup-local',
              ok: false,
              code: 'MISSING',
              confirmedOffsite: false,
              restoreVerified: false,
            },
          ],
        }),
      };
    },
    mainSha: (repo) => (repo === backendRepo ? a : b),
    ask: () => 'BACKUP ' + digest.slice(0, 12),
    requestBackup: (id) => {
      calls.push('request');
      assert.equal(id, digest);
      return { status: 0, stdout: 'QUEUED' };
    },
    api: () => {
      throw Error(canary);
    },
  };
  return {
    io,
    logs,
    calls,
    run: async (...args) => {
      const rc = await runCli(args, io);
      assert.ok(!logs.join(' ').includes(canary));
      return rc;
    },
  };
}

test('unchanged refs produce read-only diff and config report', async () => {
  const { logs, run, calls } = fixture();
  assert.equal(await run('diff'), 0);
  assert.equal(await run('config', 'diff'), 0);
  assert.match(logs.join(' '), /No file changes.*No template or validator change/);
  assert.equal(calls.filter((c) => c.endsWith('version --json')).length, 4);
});
test('complete tree distinguishes docs, permissions, code and migrations', async () => {
  for (const [path, mode, isDoc] of [
    ['README.md', '100644', true],
    ['docs/readme/image.jpg', '120000', false],
    ['docs/api/a.openapi.json', '100644', false],
    ['apps/x/migrations/V027.sql', '100644', false],
  ]) {
    const { logs, run, io } = fixture();
    io.mainSha = (repo) => (repo === backendRepo ? c : b);
    io.api = (url) =>
      url.includes('/compare/')
        ? { status: 'ahead', base_commit: { sha: a }, merge_base_commit: { sha: a } }
        : { truncated: false, tree: [{ path, mode, sha: url.includes(c) ? c : a, type: 'blob' }] };
    assert.equal(await run('diff'), 0);
    assert.equal(
      logs.some((x) => x.includes('DOCS_ONLY')),
      isDoc,
    );
    assert.ok(logs.includes('M ' + path));
  }
});
test('reject incomplete comparisons, main races and replaced release without leaking response', async () => {
  for (const kind of ['truncated', 'divergent', 'changed', 'replaced']) {
    const { logs, run, io } = fixture();
    let counter = 0;
    io.mainSha = (repo) => (repo !== backendRepo ? b : kind === 'changed' && counter++ ? a : c);
    io.api = (url) =>
      url.includes('/compare/')
        ? {
            status: kind === 'divergent' ? 'diverged' : 'ahead',
            base_commit: { sha: a },
            merge_base_commit: { sha: a },
          }
        : {
            truncated: kind === 'truncated',
            tree: [{ path: 'README.md', mode: '100644', sha: c, type: 'blob' }],
          };
    if (kind === 'replaced') io.readOps = () => receipt(counter++ ? 'f'.repeat(64) : digest);
    assert.equal(await run('diff'), 1);
    assert.ok(!logs.some((x) => x.includes('DOCS_ONLY')));
  }
});
test('config delta emits versioned names only and rejects ambiguous or missing input', () => {
  for (const side of ['backend', 'web']) {
    const before = new Map(schemaPaths[side].map((p) => [p, '100644:' + a])),
      after = new Map(before);
    const file = side === 'backend' ? 'apps/automation-service/.env.example' : '.env.example';
    after.set(file, '100644:' + c);
    const lines = compareSettings(side, before, after, (id) =>
      id === a ? 'OLD=1\nOLD_KEY=' + canary : 'NEW_KEY=' + canary + '\nOLD=2',
    ).join('\n');
    assert.match(lines, /default changed OLD/);
    assert.match(lines, /removed OLD_KEY/);
    assert.match(lines, /added NEW_KEY/);
    assert.ok(!lines.includes(canary));
    assert.throws(() => compareSettings(side, before, after, () => 'KEY=1\nKEY=2'));
    after.delete(file);
    assert.throws(() => compareSettings(side, before, after, () => ''));
  }
});
test('backup requests never pass the read-only SSH allowlist', () => {
  assert.throws(() => opsCommand(['backup', 'create']));
  assert.throws(() => opsCommand(['backup', 'status', '--execute']));
});
test('cold backup requests consent twice-checked against active receipt and window', async () => {
  const { run, calls, logs } = fixture();
  assert.equal(await run('backup', 'create'), 0);
  assert.equal(calls.filter((c) => c === 'idle').length, 2);
  assert.equal(calls.at(-1), 'request');
  assert.match(logs.join(' '), /QUEUED only/);
});
test('manual backup accepts first or older copies but rejects contradictory or changed policy', async () => {
  for (const kind of ['first', 'old', 'failed', 'timer', 'stale', 'unknown', 'change']) {
    const { io, calls, run } = fixture();
    const read = io.readOps;
    let checks = 0;
    io.readOps = (args) => {
      const response = read(args);
      if (args[0] !== 'backup') return response;
      const { results } = JSON.parse(response.stdout);
      const [setup, local] = results;
      checks++;
      Object.assign(setup, { policy: 'MANUAL', code: 'OK', ok: true });
      if (kind === 'old') Object.assign(local, { code: 'OK', ok: true, ageHours: 200 });
      if (kind === 'failed')
        Object.assign(setup, { code: 'FAILED', ok: false, serviceReady: false });
      if (kind === 'timer') setup.timerEnabled = true;
      if (kind === 'stale') Object.assign(local, { code: 'STALE', ageHours: 42 });
      if (kind === 'unknown') setup.policy = canary;
      if (kind === 'change' && checks === 2)
        Object.assign(setup, { policy: 'SCHEDULED', timerEnabled: true });
      const ok = setup.ok && local.ok;
      return { status: ok ? 0 : 1, stdout: JSON.stringify({ ok, results }) };
    };
    const allowed = ['first', 'old'].includes(kind);
    assert.equal(await run('backup', 'create'), allowed ? 0 : 1, kind);
    assert.equal(calls.includes('request'), allowed, kind);
  }
});
test('backup refuses non-interactive, unready, stale, drifted and conflicting requests', async () => {
  for (const kind of [
    'tty',
    'cancel',
    'expired',
    'unready',
    'drift',
    'busy',
    'partial',
    'contradictory',
    'invented-age',
    'wrong-digest',
  ]) {
    const { io, calls, run } = fixture();
    let n = 0;
    const read = io.readOps;
    if (kind === 'tty') io.interactive = false;
    if (kind === 'cancel') io.ask = () => 'yes';
    if (kind === 'wrong-digest') io.ask = () => 'BACKUP ' + a.slice(0, 12);
    if (kind === 'expired') io.now = () => n++ * 300000;
    if (kind === 'busy')
      io.idleWindow = () => {
        throw Error(canary);
      };
    if (kind === 'drift')
      io.readOps = (args) => (args[0] === 'version' && n++ ? receipt('a'.repeat(64)) : read(args));
    if (['unready', 'partial', 'contradictory', 'invented-age'].includes(kind))
      io.readOps = (args) => {
        const res = read(args);
        if (kind === 'unready')
          res.stdout = res.stdout.replace('"serviceReady":true', '"serviceReady":false');
        if (kind === 'partial') res.stdout = res.stdout.replace('MISSING', 'INCOMPLETE');
        if (kind === 'contradictory')
          res.stdout = res.stdout.replace('"timerEnabled":false', '"timerEnabled":true');
        if (kind === 'invented-age')
          res.stdout = res.stdout.replace('"MISSING"', '"STALE","ageHours":1');
        return res;
      };
    assert.equal(await run('backup', 'create'), 1, kind);
    assert.ok(!calls.includes('request'));
  }
});
test('no retry and no raw SSH response on uncertain outcome', async () => {
  const { io, logs, run } = fixture();
  let attempts = 0;
  io.requestBackup = () => {
    attempts++;
    throw Error(canary);
  };
  assert.equal(await run('backup', 'create'), 1);
  assert.equal(attempts, 1);
  assert.match(logs.join(' '), /unconfirmed/);
  assert.equal(await run('backup', 'create', '--yes'), 2);
});
