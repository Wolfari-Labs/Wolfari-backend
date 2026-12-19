import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  linkSync,
  lstatSync,
  readFileSync,
  renameSync,
  rmdirSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { root } from './config.mjs';
import { fixtureSession, preview } from './env-sync.mjs';

const sentinel = 'P1_DONT_ECHO_0paQue';
const input =
  '# Tiếng Việt\r\nNODE_ENV=development\r\nOTHER="a=b#' +
  sentinel +
  "\"\r\n  PRICE_WATCH_WORKER_BATCH_SIZE = '4' # giữ\r\n";
const command = (args) =>
  spawnSync(process.execPath, ['scripts/env-sync.mjs', ...args], {
    cwd: root,
    env: {},
    encoding: 'utf8',
    windowsHide: true,
    timeout: 10000,
  });
test('preview is redacted and rejects changing service, source, credentials or profile', () => {
  const report = preview(input);
  assert.equal(report.action, 'UPDATE');
  assert.doesNotMatch(JSON.stringify(report), new RegExp(sentinel));
  const allowed = { profile: report.profile, key: report.key, service: report.service };
  for (const override of [
    { key: 'GOOGLE_OAUTH_CLIENT_SECRET' },
    { key: 'SMTP_REQUIRE_TLS' },
    { key: 'DATABASE_URL' },
    { key: 'DEPLOY_ENABLED' },
    { key: 'IDENTITY_REGISTRATION_MODE' },
    { service: 'api-gateway' },
    { profile: 'production' },
    { value: '1' },
    { source: 'other' },
    { file: 'other' },
  ])
    assert.throws(() => preview(input, { ...allowed, ...override }), /SYNC_REFUSED/);
  for (const text of [
    input.replace('development', 'production'),
    input.replace("'4'", "'0'"),
    input + 'PRICE_WATCH_WORKER_BATCH_SIZE=10\n',
    input.replace('PRICE_WATCH_WORKER_BATCH_SIZE', 'OTHER_SETTING'),
  ])
    assert.throws(() => preview(text));
});

test('CLI defaults to dry-run, rejects apply with any real target or without TTY', () => {
  const dry = command(['--json']);
  assert.equal(dry.status, 0);
  assert.equal(JSON.parse(dry.stdout).status, 'DRY_RUN');
  for (const args of [
    ['--apply'],
    ['--apply', '--dev'],
    ['--apply', '--json'],
    ['--apply', sentinel],
    ['--file', sentinel],
  ]) {
    const result = command(args);
    assert.ok(result.status === 1 || result.status === 2);
    assert.doesNotMatch(result.stdout + result.stderr, new RegExp(sentinel));
  }
});

const linux = (name, fn) =>
  test(
    name,
    { skip: process.platform !== 'linux' && 'requires Linux filesystem permissions' },
    (t) => {
      const session = fixtureSession(input);
      const file = join(session.path, 'automation.fixture');
      t.after(() => {
        session.close();
        for (const name of [
          'automation.fixture',
          'pending.fixture',
          'write.lock',
          'recovery.fixture',
          'old',
          'alias',
        ]) {
          const path = join(session.path, name);
          if (lstatSync(path, { throwIfNoEntry: false })) unlinkSync(path);
        }
        rmdirSync(session.path);
      });
      fn(session, file);
    },
  );

linux(
  'bound approval, byte-identical preview, exact replacement, private recovery, idempotence',
  (session, file) => {
    const before = lstatSync(file);
    const plan = session.plan();
    assert.equal(readFileSync(file, 'utf8'), input);
    assert.equal(lstatSync(file).ctimeMs, before.ctimeMs);
    assert.throws(() => session.apply('wrong'));
    assert.doesNotMatch(JSON.stringify(plan), new RegExp(sentinel));
    assert.equal(session.apply(plan.id), 'APPLIED');
    const after = lstatSync(file);
    assert.notEqual(before.ino, after.ino);
    assert.equal(after.mode & 0o777, 0o600);
    assert.equal(after.uid, before.uid);
    assert.equal(after.gid, before.gid);
    assert.equal(readFileSync(file, 'utf8'), input.replace("'4'", "'20'"));
    const backup = join(session.path, 'recovery.fixture');
    assert.equal(lstatSync(backup).mode, after.mode);
    assert.equal(readFileSync(backup, 'utf8'), input);
    assert.throws(() => session.apply(plan.id));
    assert.equal(session.apply(session.plan().id), 'UNCHANGED');
    assert.equal(lstatSync(file).ino, after.ino);
  },
);

linux(
  'rollback after a failed postcondition restores the original, including CRLF',
  (session, file) => {
    const { id } = session.plan();
    assert.throws(
      () =>
        session.apply(id, () => {
          throw new Error(sentinel);
        }),
      /^Error: RESTORED$/,
    );
    assert.equal(readFileSync(file, 'utf8'), input);
    assert.equal(lstatSync(file).mode & 0o777, 0o600);
  },
);

for (const action of [
  'edit',
  'replace',
  'symlink',
  'hardlink',
  'read-only',
  'directory',
  'lock',
  'backup',
]) {
  linux('refuses changed or unsafe fixture: ' + action, (session, file) => {
    const { id } = session.plan();
    const old = join(session.path, 'old');
    if (action === 'edit') writeFileSync(file, input + '\n');
    if (action === 'replace' || action === 'symlink') {
      renameSync(file, old);
      if (action === 'symlink') symlinkSync(old, file);
      else writeFileSync(file, input, { mode: 0o600 });
    }
    if (action === 'hardlink') linkSync(file, join(session.path, 'alias'));
    if (action === 'read-only') chmodSync(file, 0o400);
    if (action === 'directory') chmodSync(session.path, 0o750);
    if (action === 'lock') writeFileSync(join(session.path, 'write.lock'), 'busy', { mode: 0o600 });
    if (action === 'backup') symlinkSync(file, join(session.path, 'recovery.fixture'));
    assert.throws(() => session.apply(id));
    if (action === 'symlink') assert.ok(lstatSync(file).isSymbolicLink());
    assert.equal(
      readFileSync(action === 'symlink' ? old : file, 'utf8'),
      action === 'edit' ? input + '\n' : input,
    );
  });
}
