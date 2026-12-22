import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { apps, initEnvironment, readEnv, root } from './config.mjs';
import { localPair } from './dev-pair.mjs';

let fixture, infra;
const configs = new Map();
before(async () => {
  fixture = await mkdtemp(join(tmpdir(), 'wolfari-dev-pair-'));
  await initEnvironment(root, {
    target: fixture,
    appOverrides: { 'api-gateway': { WEB_ORIGIN: 'http://127.0.0.1:5173' } },
  });
  infra = await readEnv(join(fixture, '.env'));
  for (const app of apps)
    configs.set(app.name, await readEnv(join(fixture, 'apps', app.name, '.env')));
});
after(async () => {
  if (fixture) await rm(fixture, { recursive: true, force: true });
});

test('development pair uses the pinned local proxy with all HTTP and gRPC ports distinct', () => {
  const pair = localPair(infra, configs, {});
  assert.equal(pair.target, 'http://127.0.0.1:3000');
  assert.equal(pair.ports.size, apps.length + 5 + 1);
  assert.ok(pair.ports.has(5173));
});

test('production settings are refused before probing services', () => {
  for (const env of [
    { NODE_ENV: 'production' },
    { WOLFARI_CONFIG_DIR: '/etc/wolfari' },
    { WOLFARI_DEPLOYMENT_PROFILE: 'single-host-production' },
  ])
    assert.throws(() => localPair(infra, configs, env), /DEV_PROFILE_REQUIRED/);
});

for (const [app, key, value, code] of [
  ['identity-service', 'NODE_ENV', 'production', 'DEV_PROFILE_REQUIRED'],
  [
    'identity-service',
    'DATABASE_URL',
    'postgresql://db.invalid/identity_db',
    'LOCAL_DATABASE_MISMATCH',
  ],
  [
    'api-gateway',
    'IDENTITY_HTTP_URL',
    'http://127.0.0.1:3101@outside.invalid',
    'LOCAL_SERVICE_REQUIRED',
  ],
  ['api-gateway', 'TRIP_GRPC_TARGET', 'remote.invalid:3202', 'LOCAL_SERVICE_REQUIRED'],
  ['api-gateway', 'WEB_ORIGIN', 'http://localhost:5173', 'SET_GATEWAY_WEB_ORIGIN'],
  ['trip-workspace-service', 'TRIP_GRPC_PORT', '5173', 'INVALID_OR_DUPLICATE_PORT'],
  ['trip-workspace-service', 'RABBITMQ_URL', 'amqp://remote.invalid:5672', 'LOCAL_BROKER_REQUIRED'],
  ['finance-service', 'MINIO_ENDPOINT', 'remote.invalid:9000', 'LOCAL_STORAGE_REQUIRED'],
  ['automation-service', 'SMTP_HOST', 'smtp.invalid', 'LOCAL_MAILPIT_REQUIRED'],
  ['automation-service', 'PRICE_WATCH_WORKER_ENABLED', 'true', 'DISABLE_EXTERNAL_WORKERS'],
  ['automation-service', 'PUSH_DELIVERY_ENABLED', 'true', 'DISABLE_EXTERNAL_WORKERS'],
  ['finance-service', 'PAYOS_MODE', 'live', 'DISABLE_EXTERNAL_WORKERS'],
  ['finance-service', 'MOMO_CHECKOUT_MODE', 'sandbox', 'DISABLE_EXTERNAL_WORKERS'],
]) {
  test('reject unsafe development setting ' + key, () => {
    const changed = new Map(configs);
    changed.set(app, { ...configs.get(app), [key]: value });
    assert.throws(() => localPair(infra, changed, {}), new RegExp(code));
  });
}

test('invalid commands fail without touching the environment or echoing values', () => {
  const result = spawnSync(process.execPath, ['scripts/dev-pair.mjs', 'start', 'PRIVATE_INPUT'], {
    cwd: root,
    encoding: 'utf8',
    windowsHide: true,
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /USAGE_DEV_PAIR/);
  assert.doesNotMatch(result.stderr, /PRIVATE_INPUT/);
});
