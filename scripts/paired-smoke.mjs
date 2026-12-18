// Local-only browser acceptance for sibling checkouts. Never load the developer's .env.
import { execFileSync, fork, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm, access } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { apps, appEnvironment, databaseUrl, initEnvironment, readEnv, root, services } from './config.mjs';
import { compose, run } from './infrastructure.mjs';
import { databaseTargets, migrateAll } from './migrations.mjs';
import { createTestPortAllocator } from './test-ports.mjs';

const web = resolve(root, '../Wolfari-web-new');
const endpoint = execFileSync('docker', ['context', 'inspect', '--format', '{{.Endpoints.docker.Host}}'], {encoding: 'utf8'}).trim();
if (process.env.DOCKER_HOST || !/^(unix|npipe):/.test(endpoint)) throw Error('LOCAL_DOCKER_REQUIRED');
const output = process.env.WOLFARI_SMOKE_WEB_DIST || 'dist';
await access(resolve(web, output, 'index.html'));
const temporary = await mkdtemp(resolve(tmpdir(), 'wolfari-pair-'));
const envFile = resolve(temporary, '.env');
const project = 'wolfari-pair-' + randomBytes(8).toString('hex');
const port = createTestPortAllocator();
const children = [];
let infra, stage = 'init';
async function waitFor(url, service) {
  for (let i = 0; i < 90; i++) {
    if (children.some((child) => child.exitCode !== null)) throw Error('CHILD_EXIT');
    try {
      const result = await fetch(url, { signal: AbortSignal.timeout(2500) });
      if (result.ok && service) {
        const body = await result.json();
        if (body.service === service && body.status === 'ok') return;
      } else {
        await result.body?.cancel();
        if (result.ok) return;
      }
    } catch { /* wait for listener */ }
    await sleep(500);
  }
  throw Error('NOT_READY');
}
try {
  const rootOverrides = {}, appOverrides = {}, ports = {};
  for (const key of ['POSTGRES_PORT','RABBITMQ_PORT','RABBITMQ_MANAGEMENT_PORT','MINIO_API_PORT',
    'MINIO_CONSOLE_PORT','MAILPIT_SMTP_PORT','MAILPIT_UI_PORT']) rootOverrides[key] = String(await port());
  for (const app of apps) {
    ports[app.name] = await port();
    appOverrides[app.name] = { ...appOverrides[app.name], [app.portKey]: String(ports[app.name]), WOLFARI_ISOLATED_ENV: '1' };
    if (app.service) {
      const prefix = app.service.toUpperCase();
      appOverrides['api-gateway'][prefix + '_HTTP_URL'] = 'http://127.0.0.1:' + ports[app.name];
      const grpc = await port();
      for (const name of apps) {
        const values = (appOverrides[name.name] ??= {});
        if (name === app) values[prefix + '_GRPC_PORT'] = String(grpc);
        else values[prefix + '_GRPC_TARGET'] = '127.0.0.1:' + grpc;
      }
    }
  }
  const origin = 'http://127.0.0.1:' + await port();
  appOverrides['api-gateway'].WEB_ORIGIN = origin;
  appOverrides['identity-service'].IDENTITY_LINK_BASE_URL = origin;
  appOverrides['trip-workspace-service'].TRIP_INVITATION_LINK_BASE_URL = origin;
  // Never fetch live weather or use any third-party provider in acceptance.
  appOverrides['travel-intelligence-service'].TRAVEL_WEATHER_MOCK = 'true';
  await initEnvironment(root, { target: temporary, rootOverrides, appOverrides });
  infra = await readEnv(envFile);
  if (Object.keys(rootOverrides).some((key) => infra[key] !== rootOverrides[key])) throw Error('PORT_MISMATCH');
  stage = 'compose';
  await compose(infra, ['up', '-d', '--wait', '--wait-timeout', '180'], { project, envFile });
  stage = 'migrations';
  await migrateAll(await databaseTargets(services, (service) => databaseUrl(infra, service)));
  await run(process.execPath, ['scripts/poi/load-golden.mjs','--env',
    resolve(temporary, 'apps/travel-intelligence-service/.env')], { cwd: root });
  stage = 'start';
  for (const app of apps) {
    const values = await readEnv(resolve(temporary, 'apps', app.name, '.env'));
    if (app.service && values.DATABASE_URL !== databaseUrl(infra, app.service)) throw Error('WRONG_DB');
    children.push(fork(resolve(root, 'apps', app.name, 'dist/main.js'), [], {
      cwd: root, env: appEnvironment(app, values), windowsHide: true, stdio: ['ignore','ignore','ignore','ipc'],
    }));
  }
  const gateway = 'http://127.0.0.1:' + ports['api-gateway'];
  for (const app of apps) {
    stage = app.name;
    await waitFor('http://127.0.0.1:' + ports[app.name] + '/health/' +
      (app.name === 'export-worker' ? 'live' : 'ready'), app.name);
  }
  stage = 'preview';
  children.push(spawn(process.execPath, ['node_modules/vite/bin/vite.js', 'preview', '--host',
    '127.0.0.1', '--port', new URL(origin).port, '--strictPort', '--bypass-lock', '--outDir', output], {
    cwd: web, windowsHide: true, stdio: ['pipe','ignore','inherit'], env: { ...process.env, VITE_API_PROXY_TARGET: gateway },
  }));
  await waitFor(origin + '/login');
  stage = 'browser';
  await run(process.platform === 'win32' ? 'python' : 'python3',
    ['scripts/paired-smoke.py', origin, infra.MAILPIT_UI_PORT], { cwd: root, timeout: 180000 });
} catch {
  console.error('FAIL isolated paired smoke at ' + stage);
  process.exitCode = 1;
} finally {
  for (const child of children) {
    if (child.connected) child.send('shutdown');
    else if (child.exitCode === null) child.kill();
  }
  for (let i = 0; i < 30 && children.some((c) => c.exitCode === null && !c.signalCode); i++) await sleep(200);
  for (const child of children) if (child.exitCode === null && !child.signalCode) child.kill();
  if (infra) await compose(infra, ['down', '--volumes'], { project, envFile });
  await rm(temporary, { recursive: true, force: true });
}
