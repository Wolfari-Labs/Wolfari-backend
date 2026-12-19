import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  mkdtempSync,
  readFileSync,
  writeFileSync,
  rmSync,
  renameSync,
  lstatSync,
  linkSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import common from '../packages/common/dist/index.js';
import { apps, appEnvironment, initEnvironment, readEnv, root } from './config.mjs';
import { checkTrial, initTrial } from './trial.mjs';
import { clientFingerprint } from './release-candidate.mjs';
import { parseAssignments, auditHost, readConfigFile } from './env-host.mjs';
import { checkProfile, diffSchema, inspectApp, schemaPaths, localFile } from './env-audit.mjs';

const sentinel = 'AUDIT_FIXTURE_SENTINEL_ONLY_01234567890123456789';
const origin = 'https://wolfari.example.org';
const client = 'public-fixture-client';
const sanitized = (value) =>
  assert.doesNotMatch(
    JSON.stringify(value),
    new RegExp(sentinel + '|' + client + '|re_fake|postgres(ql)?://|amqp://'),
  );
function temp(t) {
  const directory = mkdtempSync(join(tmpdir(), 'wolfari-env-check-'));
  const info = lstatSync(directory);
  t.after(() => {
    assert.equal(lstatSync(directory).ino, info.ino);
    assert.ok(lstatSync(directory).isDirectory());
    rmSync(directory, { recursive: true });
  });
  return directory;
}

test('local inspection rejects aliases and device paths before reading', (t) => {
  const directory = temp(t),
    file = join(directory, 'ordinary');
  writeFileSync(file, 'OK=1');
  assert.equal(localFile(file), 'OK=1');
  assert.throws(() => localFile(join(directory, 'WOLFARI-DEPLOY', 'fixture')), /UNSAFE_PATH/);
  if (process.platform === 'win32') {
    writeFileSync(file + ':extra', sentinel);
    for (const unsafe of [
      file + ':extra',
      file + '.',
      file + ' ',
      join(directory, 'CON.txt'),
      '\\\\?\\' + file,
    ]) {
      assert.throws(() => localFile(unsafe), /UNSAFE_PATH/);
    }
  }
});

test('dotenv names and duplicate detection agree with the loader on CRLF, UTF-8 and LF', async (t) => {
  const file = join(temp(t), 'fixture');
  for (const ending of ['\n', '\r\n']) {
    const text = [
      '# tiếng Việt',
      'FIRST = "a=b # c" # inline',
      'EMPTY=',
      "export SECOND = 'x=y'",
      'FIRST = ' + sentinel,
      'MULTI="one',
      'FIRST=not a separate setting',
      'two"',
      '',
    ].join(ending);
    writeFileSync(file, text);
    const result = parseAssignments(text);
    assert.deepEqual(result.values, await readEnv(file));
    assert.deepEqual([...result.duplicates], ['FIRST']);
    assert.equal(result.values.FIRST, sentinel);
  }
  for (const bad of ['not an assignment', 'BAD="not closed', 'BROKEN="x"trailing'])
    assert.throws(() => parseAssignments(bad));
});

test('immutable snapshot comparison ignores comments, line order and presentation but sees new keys and validators', () => {
  for (const name of schemaPaths.backend) assert.ok(lstatSync(join(root, name)).isFile());
  const file = '.env.example';
  const code = 'packages/common/src/production.ts';
  const before = { [file]: 'A="x=y"\nB=2 # note\n', [code]: 'const requireProvider = false;' };
  const after = {
    [file]: '# edited\r\nB = 2\r\nA=x=y\r\n',
    [code]: '// no effect\nconst requireProvider=false; // updated',
  };
  assert.deepEqual(diffSchema(before, after), {
    status: 'OK',
    added: [],
    removed: [],
    changed: [],
    unknown: [],
  });
  const changed = diffSchema(before, {
    [file]: 'A=x=y\nNEW_SETTING=' + sentinel,
    [code]: 'const requireProvider = true;',
  });
  assert.deepEqual(changed.added, [{ file, key: 'NEW_SETTING' }]);
  assert.deepEqual(changed.removed, [{ file, key: 'B' }]);
  assert.deepEqual(changed.changed, [file, code]);
  sanitized(changed);
  assert.deepEqual(
    diffSchema({ [code]: "const url = 'https://a';" }, { [code]: "const url = 'https://b';" })
      .changed,
    [code],
  );
  for (const missing of [null, {}, { [file]: null }, { [file]: 'A=1\nA=2' }])
    assert.equal(diffSchema(before, missing).status, 'UNKNOWN');
});

test('integration uses only passed test values, optional and obsolete provider hints are non-blocking', () => {
  const identity = apps.find((app) => app.service === 'identity');
  const automation = apps.find((app) => app.service === 'automation');
  const inspect = (app, text) => inspectApp(app, text, common.validateAppEnvironment);
  const optional = inspect(
    identity,
    'NODE_ENV=test\nGOOGLE_OAUTH_CLIENT_SECRET=\nUNRECOGNIZED=' + sentinel,
  );
  assert.equal(optional.status, 'OK');
  assert.ok(
    ['empty', 'optional', 'unknown'].every((s) => optional.issues.some((i) => i.status === s)),
  );
  const partial = inspect(identity, 'NODE_ENV=test\nGOOGLE_OAUTH_CLIENT_ID=' + client);
  assert.deepEqual(partial.issues, [
    { service: identity.name, key: 'GOOGLE_OAUTH_CLIENT_SECRET', status: 'missing' },
  ]);
  const invalid = inspect(identity, 'NODE_ENV=development\nIDENTITY_PORT=invalid');
  assert.equal(invalid.status, 'INVALID');
  const legacy = inspect(automation, 'NODE_ENV=test\nSMTP_HOST=smtp-relay.brevo.com\n');
  assert.equal(legacy.status, 'OK');
  assert.ok(legacy.issues.some((i) => i.status === 'deprecated'));
  const newlyRequired = inspectApp(identity, 'NODE_ENV=test', () => {
    throw new Error('Invalid production configuration: ' + sentinel);
  });
  assert.equal(newlyRequired.status, 'INVALID');
  sanitized([optional, partial, invalid, legacy, newlyRequired]);
});

test('dev loader runs on a generated checkout and classifies missing config without exposing paths', async (t) => {
  const directory = temp(t);
  await initEnvironment(root, { target: directory });
  const report = await checkProfile('dev', directory);
  assert.equal(report.status, 'OK');
  sanitized(report);
  const path = join(directory, 'apps', 'export-worker', '.env');
  renameSync(path, path + '.fixture');
  const missing = await checkProfile('dev', directory);
  assert.equal(missing.status, 'INVALID');
  assert.ok(missing.issues.some((i) => i.status === 'missing'));
  assert.ok(!JSON.stringify(missing).includes(directory));
  assert.equal((await checkProfile('dev', '../relative')).status, 'UNKNOWN');
  assert.equal(
    (await checkProfile('dev', join(directory, 'WoLFaRi-DePloY', 'fixture'))).status,
    'UNKNOWN',
  );
});

test('real P0 production validator and exact callback pairing run with no live providers', async (t) => {
  const directory = join(temp(t), 'isolated');
  await initTrial(directory, { production: true, publicUrl: origin });
  const config = (app) => join(directory, 'apps', app, '.env');
  const auto = config('automation-service'),
    identity = config('identity-service');
  const set = (file, key, value) => {
    let text = readFileSync(file, 'utf8');
    const line = new RegExp('^' + key + '=.*$', 'm');
    text = line.test(text)
      ? text.replace(line, () => key + '=' + JSON.stringify(value))
      : text + key + '=' + JSON.stringify(value) + '\n';
    writeFileSync(file, text);
  };
  const audit = async (overrides = {}) => {
    const report = await auditHost({
      directory,
      checkTrial,
      clientFingerprint: clientFingerprint(client),
      origin,
      apps,
      appEnvironment,
      ...overrides,
    });
    sanitized(report);
    return report;
  };
  assert.equal((await audit()).status, 'INVALID');
  set(auto, 'SMTP_PASSWORD', 're_fake_' + sentinel);
  set(identity, 'WEB_ORIGIN', origin);
  set(identity, 'GOOGLE_OAUTH_CLIENT_ID', client);
  set(identity, 'GOOGLE_OAUTH_CLIENT_SECRET', sentinel);
  set(identity, 'GOOGLE_OAUTH_REDIRECT_URIS', origin + '/auth/google/callback');
  const valid = await audit();
  assert.equal(valid.status, 'OK');
  assert.equal((await audit({ clientFingerprint: null })).status, 'UNKNOWN');
  assert.equal((await audit({ clientFingerprint: clientFingerprint('other') })).status, 'INVALID');
  assert.equal((await audit({ origin: 'https://other.example.org' })).status, 'INVALID');
  for (const [file, key, value] of [
    [auto, 'SMTP_REQUIRE_TLS', 'invalid'],
    [auto, 'SMTP_SECURE', 'false'],
    [auto, 'SMTP_PASSWORD', ''],
    [identity, 'WOLFARI_DEPLOYMENT_PROFILE', 'single-host-trial'],
    [identity, 'GOOGLE_OAUTH_CLIENT_SECRET', ''],
    [identity, 'WEB_ORIGIN', 'https://other.example.org'],
    [identity, 'GOOGLE_OAUTH_REDIRECT_URIS', origin + '/wrong'],
    [identity, 'GOOGLE_OAUTH_TOKEN_URL', 'http://127.0.0.1:4100/token'],
    [config('travel-intelligence-service'), 'OSRM_URL', 'https://invalid.example.org'],
    [auto, 'PRICE_WATCH_WORKER_ENABLED', 'true'],
    [auto, 'PUSH_DELIVERY_ENABLED', 'true'],
  ]) {
    const saved = readFileSync(file);
    set(file, key, value);
    assert.equal((await audit()).status, 'INVALID', key);
    writeFileSync(file, saved);
  }
  const before = readFileSync(auto);
  writeFileSync(auto, Buffer.concat([before, Buffer.from('SMTP_PORT=465\n')]));
  assert.ok((await audit()).issues.some((issue) => issue.status === 'duplicate'));
  writeFileSync(auto, before);
  set(auto, 'UNEXPECTED', sentinel);
  const unknown = await audit();
  assert.equal(unknown.status, 'OK');
  assert.ok(unknown.issues.some((issue) => issue.status === 'unknown'));
  assert.equal(
    (
      await audit({
        checkTrial: async () => {
          throw new Error(sentinel);
        },
      })
    ).status,
    'INVALID',
  );
  const drift = await audit({
    checkTrial: async (path) => {
      const result = await checkTrial(path);
      const infra = join(directory, '.env');
      writeFileSync(infra, readFileSync(infra, 'utf8') + '\n');
      return result;
    },
  });
  assert.equal(drift.status, 'UNKNOWN');
  linkSync(auto, join(directory, 'alias'));
  assert.throws(() => readConfigFile(auto));
  assert.equal((await audit()).status, 'INVALID');
});

test('structured and human CLI errors never echo arguments, inherited credentials or stack', () => {
  for (const args of [[sentinel], [sentinel, '--json']]) {
    const result = spawnSync(process.execPath, ['scripts/env-audit.mjs', ...args], {
      cwd: root,
      env: { SMTP_PASSWORD: sentinel },
      encoding: 'utf8',
      windowsHide: true,
      timeout: 10000,
    });
    assert.equal(result.status, 2);
    sanitized([result.stdout, result.stderr]);
    assert.equal(result.stderr, '');
    if (args.length === 2) assert.deepEqual(JSON.parse(result.stdout), { status: 'USAGE' });
  }
});
