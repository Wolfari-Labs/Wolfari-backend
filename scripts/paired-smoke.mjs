// Default acceptance uses disposable credentials. Only explicit --google-live
// may read the developer's OAuth settings, and only Identity receives the secret.
import { execFileSync, fork, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm, access, readFile, readdir, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import pg from 'pg';
import { apps, appEnvironment, databaseUrl, initEnvironment, localGoogleOAuth, readEnv, root, services } from './config.mjs';
import { compose, run } from './infrastructure.mjs';
import { databaseTargets, migrateAll } from './migrations.mjs';
import { createTestPortAllocator } from './test-ports.mjs';
import { startGoogleOAuthFixture } from './google-oauth-fixture.mjs';
import { GOOGLE_LIVE_REDIRECT_URI } from './google-oauth-live.mjs';

const live = process.argv.length === 3 && process.argv[2] === '--google-live';
if ((!live && process.argv.length > 2) || (live && process.env.CI)) throw Error('LOCAL_INTERACTIVE_ONLY');
const web = resolve(root, '../Wolfari-web-new');
const endpoint = execFileSync('docker', ['context', 'inspect', '--format', '{{.Endpoints.docker.Host}}'], {encoding: 'utf8'}).trim();
if (process.env.DOCKER_HOST || !/^(unix|npipe):/.test(endpoint)) throw Error('LOCAL_DOCKER_REQUIRED');
const output = process.env.WOLFARI_SMOKE_WEB_DIST || 'dist';
const location = relative(await realpath(web), await realpath(resolve(web, output)));
if (isAbsolute(output) || isAbsolute(location) || !location || location === '..' ||
    location.startsWith('..' + sep) || location.toLowerCase().split(sep).includes('dist-mock'))
  throw Error('LOCAL_API_BUILD_REQUIRED');
await access(resolve(web, output, 'index.html'));
async function liveSettings() {
  const app = await readEnv(resolve(root, 'apps/identity-service/.env'), { optional: true });
  const config = await localGoogleOAuth(app);
  const assets = resolve(web, output, 'assets');
  let matched = false;
  if (!config.GOOGLE_OAUTH_CLIENT_ID || !config.GOOGLE_OAUTH_CLIENT_SECRET)
    throw Error('GOOGLE_LIVE_CONFIGURATION_MISSING');
  for (const name of await readdir(assets)) {
    if (!name.endsWith('.js')) continue;
    const js = await readFile(resolve(assets, name), 'utf8');
    if (js.includes(config.GOOGLE_OAUTH_CLIENT_SECRET)) throw Error('UNSAFE_WEB_BUILD');
    if (js.includes(config.GOOGLE_OAUTH_CLIENT_ID)) matched = true;
  }
  if (!matched) throw Error('REBUILD_WEB_WITH_MATCHING_PUBLIC_GOOGLE_ID');
  return { ...config, GOOGLE_OAUTH_REDIRECT_URIS: GOOGLE_LIVE_REDIRECT_URI };
}
const liveConfig = live ? await liveSettings() : null;
const temporary = await mkdtemp(resolve(tmpdir(), 'wolfari-pair-'));
const envFile = resolve(temporary, '.env');
const project = 'wolfari-pair-' + randomBytes(8).toString('hex');
const port = createTestPortAllocator();
const children = [];
let infra, google, stage = 'init';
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
  const origin = live ? new URL(GOOGLE_LIVE_REDIRECT_URI).origin : 'http://127.0.0.1:' + await port();
  appOverrides['api-gateway'].WEB_ORIGIN = origin;
  const identity = appOverrides['identity-service'];
  Object.assign(identity, {
    IDENTITY_LINK_BASE_URL: origin,
    IDENTITY_VERIFY_LINK_PATH: '/verify-email',
    IDENTITY_RESET_LINK_PATH: '/reset-password',
  });
  // Match the public client ID in the built web app. Only the isolated Identity
  // process receives the fake secret and the test-only token and cert endpoints.
  const clientId = process.env.VITE_GOOGLE_OAUTH_CLIENT_ID?.trim();
  const browserEnv = { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUNBUFFERED: '1' };
  // Playwright debug traces can include callback URLs or form values.
  for (const key of Object.keys(browserEnv)) {
    if (/^(DEBUG$|PWDEBUG$|NODE_DEBUG$|GOOGLE_OAUTH_|WOLFARI_SMOKE_)/i.test(key)) delete browserEnv[key];
  }
  if (clientId && !live) {
    const browserKey = randomBytes(32).toString('hex');
    google = await startGoogleOAuthFixture({
      clientId, clientSecret: randomBytes(32).toString('hex'), browserKey,
      redirectUri: origin + '/auth/google/callback',
    });
    Object.assign(identity, { NODE_ENV: 'test' }, google.env);
    browserEnv.WOLFARI_SMOKE_ISSUER = new URL('/authorize', google.env.GOOGLE_OAUTH_TOKEN_URL).href;
    browserEnv.WOLFARI_SMOKE_BROWSER_KEY = browserKey;
  }
  Object.assign(appOverrides['trip-workspace-service'], {
    TRIP_INVITATION_LINK_BASE_URL: origin,
    // Exercise the real local Trip -> Finance lifecycle on disposable accounts.
    TRIP_MEMBERSHIP_LIFECYCLE_ENABLED: 'true',
  });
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
    if (liveConfig && app.name === 'identity-service') Object.assign(values, liveConfig);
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
    cwd: web, windowsHide: true, stdio: ['pipe','ignore',live ? 'ignore' : 'inherit'], env: { ...process.env, VITE_API_PROXY_TARGET: gateway },
  }));
  await waitFor(origin + '/login');
  stage = 'browser';
  if (live) {
    const db = new pg.Client({ connectionString: databaseUrl(infra, 'identity') });
    await db.connect();
    try {
      console.log('READY ' + origin + '/login — Google sign-in, reload, then log out (5 minutes).');
      const until = Date.now() + 300000;
      let signedIn = false, refreshed = false, loggedOut = false;
      while (Date.now() < until) {
        // Observe the same verified account and session family without logging any identifier.
        const { rows } = await db.query(`SELECT s.family_id,
          bool_or(s.replaced_by_session_id IS NOT NULL) AS rotated,
          bool_and(s.revoked_at IS NOT NULL) AS revoked
          FROM refresh_sessions s JOIN users u ON u.id=s.user_id
          JOIN oauth_accounts a ON a.user_id=u.id AND a.provider='google'
          WHERE u.email_verified_at IS NOT NULL AND u.status='ACTIVE'
          GROUP BY s.family_id`);
        if (rows.length && !signedIn) {
          signedIn = true;
          console.log('PASS live Google sign-in via Web-new, verified user, OAuth link and session');
        }
        if (rows.some(row => row.rotated) && !refreshed) {
          refreshed = true;
          console.log('PASS live Google session refresh');
        }
        if (rows.some(row => row.rotated && row.revoked)) {
          loggedOut = true;
          console.log('PASS live Google session family revoked after refresh');
          break;
        }
        await sleep(1000);
      }
      if (!loggedOut) throw Error('INCOMPLETE_LIVE_BROWSER_CHECK');
      await sleep(1500);
    } finally { await db.end(); }
  } else {
    await run(process.platform === 'win32' ? 'python' : 'python3',
      ['scripts/paired-smoke.py', origin, infra.MAILPIT_UI_PORT], { cwd: root, env: browserEnv, timeout: 240000 });
  }
} catch {
  console.error('FAIL isolated paired smoke at ' + stage);
  process.exitCode = 1;
} finally {
  await google?.close();
  for (const child of children) {
    if (child.connected) child.send('shutdown');
    else if (child.exitCode === null) child.kill();
  }
  for (let i = 0; i < 30 && children.some((c) => c.exitCode === null && !c.signalCode); i++) await sleep(200);
  for (const child of children) if (child.exitCode === null && !child.signalCode) child.kill();
  if (infra) await compose(infra, ['down', '--volumes'], { project, envFile });
  await rm(temporary, { recursive: true, force: true });
}
