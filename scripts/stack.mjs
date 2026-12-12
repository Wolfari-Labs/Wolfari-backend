// Whole-system Docker Compose stack (compose.stack.yml) for grading and demos.
// Needs only Node 24 and Docker on the host: this file imports Node built-ins and config.mjs.
//
//   node scripts/stack.mjs init      generate .local/stack (secrets once, kept on rerun)
//   node scripts/stack.mjs up        init, build images, start everything and wait until healthy
//   node scripts/stack.mjs check     gateway readiness and container status
//   node scripts/stack.mjs down      stop containers; volumes (data) are kept
//   node scripts/stack.mjs compose … any other `docker compose` command for this stack
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { apps, appNames, initEnvironment, readEnv, root, services } from './config.mjs';

export const stackRoot = resolve(root, '.local/stack');
export const project = 'wolfari-stack';
export const composeFile = resolve(root, 'compose.stack.yml');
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
  // Inside the stack every process shares one loopback, so the standard local ports apply.
  await initEnvironment(root, { target, appOverrides: stackAppOverrides(webOrigin) });
  const env = await readEnv(resolve(target, '.env'));
  for (const [name, values] of Object.entries(infrastructureEnvFiles(env)))
    await writeEnvFile(resolve(target, name), values);
  const urls = {};
  for (const service of services) {
    const values = await readEnv(resolve(target, 'apps', appNames[service], '.env'));
    urls[`${service.toUpperCase()}_DATABASE_URL`] = values.DATABASE_URL;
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

export const composeArgs = (args) => [
  'compose',
  '--project-name',
  project,
  '-f',
  composeFile,
  ...args,
];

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
  if (command === 'up' && !args.length) {
    await init();
    await run('docker', composeArgs(['up', '-d', '--build', '--wait', '--wait-timeout', '600']));
    return checkStack();
  }
  if (command === 'check' && !args.length) return checkStack();
  if (command === 'down' && !args.length) return run('docker', composeArgs(['down']));
  if (command === 'compose' && args.length) return run('docker', composeArgs(args));
  throw new Error('Usage: node scripts/stack.mjs init|up|check|down|compose <args>');
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href)
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
