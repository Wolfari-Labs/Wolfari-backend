import assert from 'node:assert/strict';
import { test } from 'node:test';
import { activeReceipt, selectArtifact, discoverRelease } from './release-discovery.mjs';
import { backendRepo } from './release-candidate.mjs';
import { sameCandidate } from './release-ops.mjs';
import { opsCommand } from './release-admin.mjs';
import { compareContract, windowProgram } from './release-config.mjs';
import { spawnSync } from 'node:child_process';
const B = 'a'.repeat(40),
  W = 'b'.repeat(40),
  W0 = '0'.repeat(40),
  W1 = '1'.repeat(40),
  D = 'c'.repeat(64),
  Z = 'f'.repeat(40);

const candidate = {
  backend: B,
  web: W,
  runId: '204',
  artifactId: '300',
  attempt: 1,
  digest: D,
  client: D,
  artifactDigest: D,
  expiresAt: '2031-01-01T00:00:00Z',
};
const active = (b = B, w = W0, extra = {}) => ({
  status: 0,
  stdout: JSON.stringify({
    ok: true,
    results: [
      {
        check: 'version',
        ok: true,
        backend: b,
        web: w,
        prepared: D,
        processesMatched: 7,
        pairMatch: true,
        release: '/srv/wolfari/releases/' + b.slice(0, 12) + '-' + w.slice(0, 12),
        ...extra,
      },
    ],
  }),
});
const art = (id, rid = 200 + id, head = B) => ({
  id,
  name: 'paired-amd64',
  expired: false,
  workflow_run: {
    head_branch: 'main',
    head_sha: head,
    id: rid,
    repository_id: 1,
    head_repository_id: 1,
  },
});
const verify = (rid, id) => ({ ...candidate, artifactId: id, runId: rid });
for (const key of Object.keys(candidate))
  test('re-pin ' + key, () =>
    assert.throws(() => sameCandidate(candidate, { ...candidate, [key]: null })),
  );
test('empty, broken and unverified receipts', () => {
  for (const x of [
    { status: 0, stdout: '' },
    active(B, W, { pairMatch: false }),
    active(B, W, { release: 'invalid' }),
    active(B, W, { processesMatched: 6 }),
    active(B, W, { prepared: 'bad' }),
  ])
    assert.throws(() => activeReceipt(x));
});
test('missing pages refuse uniqueness', async () =>
  assert.rejects(() =>
    selectArtifact(B, W, () => ({ artifacts: [art(1)], total_count: 2 }), verify),
  ));
test('duplicate history and ambiguous exact pair rejected', async () => {
  for (const list of [
    [art(1), art(1)],
    [art(1), art(2)],
  ])
    await assert.rejects(() =>
      selectArtifact(B, W, () => ({ artifacts: list, total_count: 2 }), verify),
    );
});
test('second page and former same-backend web package', async () => {
  const list = [...Array.from({ length: 99 }, (_, i) => art(i + 1, i + 1, Z)), art(100), art(101)];
  const res = await selectArtifact(
    B,
    W,
    (p) => ({
      artifacts: p.endsWith('=1') ? list.slice(0, 100) : list.slice(100),
      total_count: 101,
    }),
    (rid, id) => ({ ...verify(rid, id), web: id === '100' ? W1 : W }),
  );
  assert.equal(res.candidate.artifactId, '101');
});
test('expired match is not used', async () => {
  const res = await selectArtifact(
    B,
    W,
    () => ({ total_count: 1, artifacts: [{ ...art(9), expired: true }] }),
    () => assert.fail(),
  );
  assert.equal(res.expired, true);
  assert.equal(res.candidate, undefined);
});
function discovery(extra = {}) {
  let clock = 0;
  return {
    api: () => ({ id: 1, type: 'User' }),
    readOps: () => active(),
    idleWindow: () => {},
    mainSha: (r) => (r === backendRepo ? B : W),
    checkCI: () => ({ status: 'success' }),
    running: () => false,
    now: () => clock,
    sleep: (v) => (clock += v),
    selectArtifact: () => ({ candidate }),
    ...extra,
  };
}
const quiet = { log: () => {}, wait: true };
test('two Web changes with only latest pending, one VPS read', async () => {
  let current = W1,
    checked = 0,
    host = 0,
    selected = [];
  const d = await discoverRelease(
    quiet,
    discovery({
      mainSha: (r) => (r === backendRepo ? B : current),
      readOps: () => {
        host++;
        return active();
      },
      running: () => ++checked <= 2,
      sleep: () => {
        current = W;
      },
      selectArtifact: (b, w) => {
        selected.push(w);
        return { candidate };
      },
    }),
  );
  assert.equal(d.status, 'READY');
  assert.equal(host, 1);
  assert.deepEqual(selected, [W]);
});
test('green Web CI just before dispatch waits for the same pair without a second SSH probe', async () => {
  let reads = 0,
    probes = 0;
  const io = discovery({
    readOps: () => {
      probes++;
      return active();
    },
    selectArtifact: () => (++reads === 1 ? {} : { candidate }),
  });
  assert.equal((await discoverRelease(quiet, io)).status, 'READY');
  assert.equal(probes, 1);
  assert.equal(reads, 2);
  assert.equal(
    (await discoverRelease({ log: () => {} }, discovery({ selectArtifact: () => ({}) }))).status,
    'MISSING',
  );
});

test('main changed during lookup', async () => {
  let n = 0;
  await assert.rejects(
    () =>
      discoverRelease(
        quiet,
        discovery({ mainSha: (r) => (r === backendRepo ? B : ++n === 1 ? W : W1) }),
      ),
    /changed/,
  );
});
test('bounded wait, no lookup while running', async () => {
  let calls = 0;
  const d = await discoverRelease(
    quiet,
    discovery({ running: () => ++calls > 0, selectArtifact: () => assert.fail() }),
  );
  assert.equal(d.status, 'PENDING');
  assert(calls > 1 && calls < 25);
});

test('no lookup when the verified pair is running and a host audit is mandatory', async () => {
  let audits = 0;
  const io = discovery({
    readOps: () => active(B, W),
    auditCurrent: () => {
      audits++;
    },
    selectArtifact: () => assert.fail(),
  });
  assert.equal((await discoverRelease(quiet, io)).status, 'UP_TO_DATE');
  assert.equal(audits, 1);
  io.auditCurrent = () => {
    throw Error('unverified');
  };
  await assert.rejects(() => discoverRelease(quiet, io), /unverified/);
});

test('read transport does not accept fragments, arbitrary services or mutating commands', () => {
  for (const args of [
    ['logs', 'a&b'],
    ['logs', 'finance;exit'],
    ['doctor', '--full'],
    ['restart', 'trip', '--execute'],
    ['logs', '..'],
    ['version', '--expect-digest', D + ';exit', '--json'],
  ])
    assert.throws(() => opsCommand(args));
  assert.equal(
    opsCommand(['logs', 'identity']),
    'sudo -n /usr/local/sbin/wolfari-ops logs identity',
  );
});

test('baseline must exist and only semantic template changes appear', () => {
  const file = '.env.example',
    old = new Map([[file, 'a']]),
    next = new Map([[file, 'b']]);
  assert.throws(() => compareContract(old, new Map(), [file], () => assert.fail()), /unknown/);
  for (const [text, changed] of [
    ['# optional\nB=\nA=1', []],
    ['A=1\nB=\nNEW_KEY=', [file]],
  ]) {
    assert.deepEqual(
      compareContract(old, next, [file], (oid) => (oid === 'a' ? 'A=1\nB=' : text)),
      changed,
    );
  }
});

test('host program is self-contained, has a fixed entry point and keeps recovery independent', () => {
  assert.throws(() => windowProgram('plan', 'invalid'));
  assert.doesNotMatch(windowProgram('close'), /^ENV_AUDIT_B64 =/);
  const program = windowProgram('plan', D);
  const audit = Buffer.from(
    program.match(/^ENV_AUDIT_B64 = "([A-Za-z0-9+/=]+)"/)[1],
    'base64',
  ).toString();
  assert.match(audit, /await auditHost/);
  const parse = spawnSync(process.execPath, ['--input-type=module', '--check'], {
    input: audit,
    env: {},
    windowsHide: true,
  });
  assert.equal(parse.status, 0);
});
