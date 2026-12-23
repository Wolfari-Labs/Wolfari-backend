// Whole-system Docker Compose stack (compose.stack.yml) for grading and demos.
// Needs only Node 24 and Docker on the host: this file imports Node built-ins and config.mjs.
//
//   node scripts/stack.mjs init      generate .local/stack (secrets once, kept on rerun)
//   node scripts/stack.mjs full    backend, two sibling web builds, local OSRM when available
//   node scripts/stack.mjs up        init, build images, start everything and wait until healthy
//   node scripts/stack.mjs check     gateway readiness and container status
//   node scripts/stack.mjs down      stop containers; volumes (data) are kept
//   node scripts/stack.mjs compose … any other `docker compose` command for this stack
// STACK_POSTGRES_PORT=35432 also publishes PostgreSQL for a database client (off by default).
import { spawn } from 'node:child_process';
import { access, mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { apps, appNames, initEnvironment, readEnv, root, services } from './config.mjs';

export const stackRoot = resolve(root, '.local/stack');
export const project = 'wolfari-stack';
export const composeFile = resolve(root, 'compose.stack.yml');
/** Publishes PostgreSQL on the host; added only when STACK_POSTGRES_PORT is set. */
export const postgresPortFile = resolve(root, 'compose.stack.postgres-port.yml');
export const webComposeFile = resolve(root, 'compose.stack.web.yml');
export const osrmComposeFile = resolve(root, 'compose.stack.osrm.yml');
export const defaultWebOrigin = 'http://127.0.0.1:5173';

/** Same feature flags as the demo profile, so Saga recovery, outbox and notices are all on. */
export function stackAppOverrides(webOrigin = defaultWebOrigin) {
  const result = {};
  for (const app of apps) result[app.name] = { NODE_ENV: 'development', WOLFARI_ISOLATED_ENV: '1' };
  Object.assign(result['api-gateway'], {
    WEB_ORIGIN: webOrigin,
    GATEWAY_LOCAL_RATE_LIMIT_MULTIPLIER: '20',
  });
  Object.assign(result['identity-service'], {
    IDENTITY_LINK_BASE_URL: webOrigin,
    IDENTITY_VERIFY_LINK_PATH: '/verify-email',
    IDENTITY_RESET_LINK_PATH: '/reset-password',
  });
  Object.assign(result['trip-workspace-service'], {
    TRIP_INVITATION_LINK_BASE_URL: webOrigin,
    TRIP_OUTBOX_ENABLED: 'true',
    TRIP_MEMBERSHIP_LIFECYCLE_ENABLED: 'true',
  });
  Object.assign(result['finance-service'], {
    MOMO_SANDBOX_MODE: 'disabled',
    FINANCE_OUTBOX_ENABLED: 'true',
  });
  Object.assign(result['automation-service'], {
    PRICE_WATCH_WORKER_ENABLED: 'true',
    AUTOMATION_FINANCE_NOTIFICATION_ENABLED: 'true',
  });
  return result;
}

export function webOriginFrom(value) {
  const origin = value?.trim() || defaultWebOrigin;
  let url;
  try {
    url = new URL(origin);
  } catch {
    throw new Error('STACK_WEB_ORIGIN must be an http(s) origin such as http://127.0.0.1:5173');
  }
  if (!['http:', 'https:'].includes(url.protocol) || url.origin !== origin)
    throw new Error('STACK_WEB_ORIGIN must be an http(s) origin such as http://127.0.0.1:5173');
  return origin;
}

/** compose.stack.yml service that answers each internal address key. */
const containerHosts = {
  DATABASE_URL: 'postgres',
  RABBITMQ_URL: 'rabbitmq',
  MINIO_ENDPOINT: 'minio',
  SMTP_HOST: 'mailpit',
  ...Object.fromEntries(
    services.flatMap((service) => [
      [`${service.toUpperCase()}_GRPC_TARGET`, appNames[service]],
      [`${service.toUpperCase()}_HTTP_URL`, appNames[service]],
    ]),
  ),
};

function onContainerHost(key, value, host) {
  if (key === 'SMTP_HOST') return value === '127.0.0.1' ? host : undefined;
  if (!value.includes('://')) {
    const port = /^127\.0\.0\.1:(\d+)$/.exec(value)?.[1];
    return port && `${host}:${port}`;
  }
  const url = new URL(value);
  if (url.hostname !== '127.0.0.1') return undefined;
  url.hostname = host;
  // Internal HTTP base URLs are bare origins (no trailing slash), as the Gateway requires.
  return key.endsWith('_HTTP_URL') ? url.origin : url.href;
}

/**
 * Overlay loaded after an app's .env in compose.stack.yml: container network mode, with every
 * internal address that points at 127.0.0.1 moved to the container that serves it. Browser-facing
 * origins (WEB_ORIGIN, *_LINK_BASE_URL) and anything else stay as generated.
 */
export function containerEnv(values) {
  const result = { WOLFARI_INTERNAL_NETWORK: 'container' };
  for (const [key, host] of Object.entries(containerHosts)) {
    const moved = values[key] && onContainerHost(key, values[key], host);
    if (moved) result[key] = moved;
  }
  return result;
}

/** Per-container env files: each infrastructure container only sees its own credentials. */
export function infrastructureEnvFiles(env) {
  return {
    'postgres.env': {
      POSTGRES_USER: env.POSTGRES_USER,
      POSTGRES_PASSWORD: env.POSTGRES_PASSWORD,
      POSTGRES_DB: 'postgres',
      ...Object.fromEntries(
        services.flatMap((service) => {
          const prefix = service.toUpperCase();
          return [
            [`${prefix}_DB_USER`, env[`${prefix}_DB_USER`]],
            [`${prefix}_DB_PASSWORD`, env[`${prefix}_DB_PASSWORD`]],
          ];
        }),
      ),
    },
    'rabbitmq.env': {
      RABBITMQ_DEFAULT_USER: env.RABBITMQ_DEFAULT_USER,
      RABBITMQ_DEFAULT_PASS: env.RABBITMQ_DEFAULT_PASS,
    },
    'minio.env': {
      MINIO_ROOT_USER: env.MINIO_ROOT_USER,
      MINIO_ROOT_PASSWORD: env.MINIO_ROOT_PASSWORD,
    },
  };
}

async function writeEnvFile(path, values) {
  for (const [key, value] of Object.entries(values))
    if (typeof value !== 'string' || !value || /[\s$"'`\\]/.test(value))
      throw new Error(`STACK_ENV_INVALID: ${key}`);
  const body = Object.entries(values)
    .map(([key, value]) => `${key}=${value}`)
    .join('\n');
  await writeFile(path, `${body}\n`, { mode: 0o600 });
}

export async function initStack({
  webOrigin = webOriginFrom(process.env.STACK_WEB_ORIGIN),
  target = stackRoot,
} = {}) {
  await mkdir(target, { recursive: true });
  // The .env files keep the standard loopback addresses of `pnpm env:init` (its rerun checks
  // them); each container.env overlay moves them to Docker service names.
  await initEnvironment(root, { target, appOverrides: stackAppOverrides(webOrigin) });
  const env = await readEnv(resolve(target, '.env'));
  for (const [name, values] of Object.entries(infrastructureEnvFiles(env)))
    await writeEnvFile(resolve(target, name), values);
  const urls = {};
  for (const app of apps) {
    const overlay = containerEnv(await readEnv(resolve(target, 'apps', app.name, '.env')));
    await writeEnvFile(resolve(target, 'apps', app.name, 'container.env'), overlay);
    if (app.service) urls[`${app.service.toUpperCase()}_DATABASE_URL`] = overlay.DATABASE_URL;
  }
  await writeEnvFile(resolve(target, 'migrate.env'), urls);
  return { target, webOrigin };
}

function run(command, args) {
  return new Promise((accept, reject) => {
    const child = spawn(command, args, { cwd: root, stdio: 'inherit', windowsHide: true });
    child.once('error', reject);
    child.once('exit', (code, signal) =>
      code === 0 ? accept() : reject(new Error(`${command} ${args[0]} failed (${code ?? signal})`)),
    );
  });
}

export const composeArgs = (args, env = process.env) => [
  'compose',
  '--project-name',
  project,
  '-f',
  composeFile,
  ...(env.STACK_POSTGRES_PORT ? ['-f', postgresPortFile] : []),
  ...(env.STACK_WEB_APPS === '1' ? ['-f', webComposeFile] : []),
  ...(env.STACK_OSRM === '1' ? ['-f', osrmComposeFile] : []),
  ...args,
];
// --remove-orphans drops containers the compose file no longer defines, such as the `net`
// container of earlier stacks, which would keep holding the published ports.
export const upArgs = [
  'up',
  '-d',
  '--build',
  '--remove-orphans',
  '--wait',
  '--wait-timeout',
  '600',
];
export const downArgs = ['down', '--remove-orphans'];

export async function checkStack(port = process.env.STACK_GATEWAY_PORT || '3000') {
  const response = await fetch(`http://127.0.0.1:${port}/health/ready`, {
    signal: AbortSignal.timeout(5000),
  });
  const body = await response.json();
  if (!response.ok || body.status !== 'ok')
    throw new Error(`GATEWAY_NOT_READY: ${response.status}`);
  console.log(`PASS api-gateway http://127.0.0.1:${port}/health/ready`);
  await run('docker', composeArgs(['ps']));
}

async function init() {
  const { target, webOrigin } = await initStack();
  console.log(`Stack config ready in ${target} (secrets kept on rerun). Web origin: ${webOrigin}`);
}

async function main() {
  const [command, ...args] = process.argv.slice(2);
  if (command === 'init' && !args.length) return init();
  const reuseImages = command === 'full' && args.length === 1 && args[0] === '--no-build';
  if (command === 'full' && (!args.length || reuseImages)) {
    // The frontends have independent lockfiles. Serve only their real API builds.
    for (const dir of ['Wolfari-web-new', 'web-admin']) {
      const path = resolve(root, '..', dir, 'dist', 'index.html');
      await access(path).catch(() => {
        throw new Error('Run corepack pnpm build in ' + dir + ' first.');
      });
    }
    if (webOriginFrom(process.env.STACK_WEB_ORIGIN) !== defaultWebOrigin)
      throw new Error('Full local stack requires STACK_WEB_ORIGIN=' + defaultWebOrigin);
    process.env.STACK_WEB_APPS = '1';
    const graph = resolve(root, '.local/osrm/vietnam-latest.osrm.partition');
    if (
      await access(graph).then(
        () => true,
        () => false,
      )
    )
      process.env.STACK_OSRM = '1';
  }
  if (['up', 'full'].includes(command) && (!args.length || reuseImages)) {
    await init();
    const options = reuseImages
      ? upArgs.map((arg) => (arg === '--build' ? '--no-build' : arg))
      : upArgs;
    await run('docker', composeArgs(options));
    return checkStack();
  }
  if (command === 'check' && !args.length) return checkStack();
  if (command === 'down' && !args.length) return run('docker', composeArgs(downArgs));
  if (command === 'compose' && args.length) return run('docker', composeArgs(args));
  throw new Error(
    'Usage: node scripts/stack.mjs init|up|full [--no-build]|check|down|compose <args>',
  );
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href)
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
