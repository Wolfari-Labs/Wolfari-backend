// Start an existing development pair. Provisioning and migrations are separate, explicit actions.
import { fork, spawn } from 'node:child_process';
import { access } from 'node:fs/promises';
import { createConnection, createServer } from 'node:net';
import { join, resolve } from 'node:path';
import { apps, databaseUrl, readEnv, root, services, validateInfra } from './config.mjs';
import { isEntrypoint } from './cli-entrypoint.mjs';

const web = resolve(root, '../Wolfari-web-new');
const host = '127.0.0.1';
const webPort = 5173;
const origin = 'http://' + host + ':' + webPort;

class DevCheckError extends Error {}
function requireLocal(ok, reason) {
  if (!ok) throw new DevCheckError(reason);
}

export function localPair(infra, configs, env) {
  requireLocal(
    !env.WOLFARI_CONFIG_DIR &&
      !env.WOLFARI_DEPLOYMENT_PROFILE &&
      env.NODE_ENV !== 'production' &&
      !infra.WOLFARI_DEPLOYMENT_PROFILE,
    'DEV_PROFILE_REQUIRED',
  );
  validateInfra(infra);
  const ports = new Set([webPort]);
  for (const app of apps) {
    const config = configs.get(app.name);
    requireLocal(
      config?.NODE_ENV === 'development' && !config.WOLFARI_DEPLOYMENT_PROFILE,
      'DEV_PROFILE_REQUIRED',
    );
    if (app.service)
      requireLocal(
        config.DATABASE_URL === databaseUrl(infra, app.service),
        'LOCAL_DATABASE_MISMATCH',
      );
    if (config.RABBITMQ_URL) {
      const url = new URL(config.RABBITMQ_URL);
      requireLocal(
        url.protocol === 'amqp:' &&
          url.hostname === host &&
          url.port === infra.RABBITMQ_PORT &&
          !url.search &&
          !url.hash,
        'LOCAL_BROKER_REQUIRED',
      );
    }
    if (config.MINIO_ENDPOINT)
      requireLocal(
        config.MINIO_ENDPOINT === host + ':' + infra.MINIO_API_PORT,
        'LOCAL_STORAGE_REQUIRED',
      );
    for (const [key, value] of Object.entries(config)) {
      if (key.endsWith('_GRPC_TARGET') || key.endsWith('_HTTP_URL'))
        requireLocal(
          (key.endsWith('_GRPC_TARGET')
            ? /^127\.0\.0\.1:\d+$/
            : /^http:\/\/127\.0\.0\.1:\d+$/
          ).test(value),
          'LOCAL_SERVICE_REQUIRED',
        );
      if (key === app.portKey || key.endsWith('_GRPC_PORT')) {
        requireLocal(
          /^\d+$/.test(value) && +value >= 1024 && +value <= 65535 && !ports.has(+value),
          'INVALID_OR_DUPLICATE_PORT',
        );
        ports.add(+value);
      }
    }
    requireLocal(config[app.portKey], 'MISSING_APP_PORT');
  }
  const gateway = configs.get('api-gateway');
  const automation = configs.get('automation-service');
  const finance = configs.get('finance-service');
  requireLocal(gateway.WEB_ORIGIN === origin, 'SET_GATEWAY_WEB_ORIGIN_TO_' + origin);
  requireLocal(
    automation.SMTP_HOST === host && automation.SMTP_PORT === infra.MAILPIT_SMTP_PORT,
    'LOCAL_MAILPIT_REQUIRED',
  );
  requireLocal(
    automation.PRICE_WATCH_WORKER_ENABLED !== 'true' &&
      automation.PUSH_DELIVERY_ENABLED !== 'true' &&
      finance.PAYOS_MODE !== 'live' &&
      [finance.MOMO_CHECKOUT_MODE, finance.MOMO_SANDBOX_MODE].every(
        (mode) => !mode || mode === 'disabled',
      ),
    'DISABLE_EXTERNAL_WORKERS_AND_PAYMENTS',
  );
  return { ports, target: 'http://' + host + ':' + gateway.GATEWAY_PORT };
}

function checkPort(port, free) {
  return new Promise((done, fail) => {
    const reason = () =>
      fail(new DevCheckError((free ? 'BUSY_PORT_' : 'INFRA_UNAVAILABLE_') + port));
    if (free) {
      const server = createServer();
      server.once('error', reason);
      server.listen(port, host, () => server.close(done));
    } else {
      const socket = createConnection({ port, host, timeout: 2000 });
      socket.once('connect', () => {
        socket.destroy();
        done();
      });
      socket.once('error', reason);
      socket.once('timeout', () => {
        socket.destroy();
        reason();
      });
    }
  });
}

async function check() {
  requireLocal(process.versions.node.split('.')[0] === '24', 'NODE_24_REQUIRED');
  await Promise.all([
    access(join(root, 'node_modules/pg/package.json')),
    access(join(web, 'node_modules/vite/bin/vite.js')),
  ]).catch(() => {
    throw new DevCheckError('INSTALL_FROZEN_DEPENDENCIES_IN_BOTH_REPOS');
  });
  const infra = await readEnv(join(root, '.env'));
  const configs = new Map();
  for (const app of apps)
    configs.set(app.name, await readEnv(join(root, 'apps', app.name, '.env')));
  const pair = localPair(infra, configs, process.env);
  for (const port of pair.ports) await checkPort(port, true);
  for (const key of [
    'POSTGRES_PORT',
    'RABBITMQ_PORT',
    'MINIO_API_PORT',
    'MAILPIT_SMTP_PORT',
    'MAILPIT_UI_PORT',
  ])
    await checkPort(+infra[key], false);
  const { databaseTargets, doctor } = await import('./migrations.mjs');
  for (const target of await databaseTargets(services, (service) => databaseUrl(infra, service)))
    requireLocal((await doctor(target)).status === 'OK', 'CHECK_LOCAL_SCHEMA_' + target.service);
  console.log(
    'PASS local configuration, free app ports, infrastructure TCP, 5 migration histories',
  );
  return pair.target;
}

function start(target) {
  requireLocal(process.env.npm_execpath, 'USE_COREPACK_PNPM_DEV_PAIR_START');
  const backend = fork(join(root, 'scripts/dev.mjs'), [], { cwd: root, windowsHide: true });
  let frontend,
    health,
    stopping = false;
  function stop(failed = false) {
    if (stopping) return;
    stopping = true;
    if (failed) process.exitCode = 1;
    if (backend.connected) backend.send('shutdown');
    health?.kill();
    frontend?.kill();
  }
  process.on('SIGINT', () => stop());
  process.on('SIGTERM', () => stop());
  process.on('message', (msg) => {
    if (msg === 'shutdown') stop();
  });
  backend.once('error', () => stop(true));
  backend.once('exit', () => {
    stop(true);
    if (process.connected) process.disconnect();
  });
  backend.once('message', (msg) => {
    if (stopping || msg?.type !== 'apps-started') return;
    health = spawn(process.execPath, ['scripts/cli.mjs', 'dev:check'], {
      cwd: root,
      stdio: 'inherit',
      windowsHide: true,
    });
    health.once('error', () => stop(true));
    health.once('exit', (code) => {
      health = undefined;
      if (stopping) return;
      if (code !== 0) return stop(true);
      frontend = spawn(
        process.execPath,
        [
          'node_modules/vite/bin/vite.js',
          '--host',
          host,
          '--port',
          String(webPort),
          '--strictPort',
        ],
        {
          cwd: web,
          stdio: 'inherit',
          windowsHide: true,
          env: { ...process.env, VITE_API_PROXY_TARGET: target, VITE_DATA_MODE: 'api' },
        },
      );
      frontend.once('error', () => stop(true));
      frontend.once('exit', () => stop(true));
    });
  });
}

if (isEntrypoint(import.meta)) {
  try {
    const [cmd = 'check', ...rest] = process.argv.slice(2);
    requireLocal(!rest.length && ['check', 'start'].includes(cmd), 'USAGE_DEV_PAIR_CHECK_OR_START');
    const target = await check();
    if (cmd === 'start') start(target);
  } catch (error) {
    // Never forward connection errors, invalid URLs, file contents or credentials.
    const label =
      error instanceof DevCheckError ? error.message : 'CHECK_LOCAL_ENV_FILES_AND_DATABASE';
    console.error('FAIL dev:pair ' + label + ' (deployment/LOCAL_STAGING.md)');
    process.exitCode = 1;
  }
}
