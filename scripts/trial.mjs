import { access, chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve, isAbsolute, parse, sep } from 'node:path';
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { isEntrypoint } from './cli-entrypoint.mjs';
import { healthEndpoints, probeHealth } from './trial-health.mjs';
import { apps, root, initEnvironment, readEnv, appEnvironment, services } from './config.mjs';
import { databaseTargets, migrateAll, migrationFiles } from './migrations.mjs';

const require = createRequire(import.meta.url);
const { validateAppEnvironment, PRODUCTION_PROFILE, TRIAL_PROFILE, payosReturnToken, payosReturnTarget, readPushScope, isMinioMetricsEndpoint } =
  require('../packages/common/dist/index.js');
export const trialProject = 'wolfari-trial';
export const productionProject = 'wolfari-production';
export const origin = 'https://wolfari.thepiece.io.vn';
function publicOrigin(value) {
  if (typeof value !== 'string' || !URL.canParse(value) ||
      new URL(value).origin !== value || new URL(value).protocol !== 'https:' ||
      !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(new URL(value).hostname) ||
      /\.(?:local|localhost|invalid|test|example)$/.test(new URL(value).hostname))
    throw new Error('INVALID_PUBLIC_ORIGIN');
  return value;
}
export function configDirectory(value = process.env.WOLFARI_CONFIG_DIR ?? '/etc/wolfari') {
  if (
    !isAbsolute(value) ||
    resolve(value) === parse(resolve(value)).root ||
    resolve(value) === root ||
    resolve(value).startsWith(root + sep)
  )
    throw new Error('TRIAL_CONFIG_MUST_BE_SEPARATE_ABSOLUTE_PATH');
  return resolve(value);
}
async function writeEnv(path, values) {
  for (const value of Object.values(values))
    if (/[\r\n]/.test(String(value))) throw new Error('MULTILINE_ENV_NOT_ALLOWED');
  await writeFile(
    path,
    Object.entries(values)
      .map(([key, value]) => `${key}=${JSON.stringify(String(value))}`)
      .join('\n') + '\n',
    { mode: 0o600 },
  );
  await chmod(path, 0o600);
}
export async function initTrial(directory, { production = false, publicUrl } = {}) {
  const deploymentOrigin = production ? publicOrigin(publicUrl) : origin;
  const profile = production ? PRODUCTION_PROFILE : TRIAL_PROFILE;
  const project = production ? productionProject : trialProject;
  configDirectory(directory);
  try {
    await access(directory);
    throw new Error('TRIAL_INIT_REQUIRES_NEW_DIRECTORY');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  await mkdir(directory, { recursive: true, mode: 0o700 });
  await initEnvironment(root, { target: directory });
  const shared = await readEnv(resolve(directory, '.env'));
  // Root infra env has no JWT/service credentials; apps receive only their own keys.
  const infra = Object.fromEntries(
    Object.entries(shared).filter(([key]) =>
      /^(POSTGRES_|IDENTITY_DB_|TRIP_DB_|TRAVEL_DB_|FINANCE_DB_|AUTOMATION_DB_|RABBITMQ_DEFAULT_|RABBITMQ_PORT$|RABBITMQ_MANAGEMENT_PORT$|MINIO_ROOT_|MINIO_API_PORT$|MINIO_CONSOLE_PORT$)/.test(
        key,
      ),
    ),
  );
  await writeEnv(resolve(directory, '.env'), infra);
  for (const app of apps) {
    const path = resolve(directory, 'apps', app.name, '.env');
    const values = await readEnv(path);
    Object.assign(values, {
      NODE_ENV: 'production',
      WOLFARI_DEPLOYMENT_PROFILE: profile,
      WOLFARI_ISOLATED_ENV: '1',
    });
    if (app.name === 'api-gateway')
      Object.assign(values, { WEB_ORIGIN: deploymentOrigin, GATEWAY_LOCAL_RATE_LIMIT_MULTIPLIER: '1' });
    if (app.name === 'identity-service')
      Object.assign(values, {
        WEB_ORIGIN: deploymentOrigin,
        IDENTITY_LINK_BASE_URL: deploymentOrigin,
        ...(production ? { IDENTITY_REGISTRATION_MODE: 'closed' } : {}),
        IDENTITY_VERIFY_LINK_PATH: '/verify-email',
        IDENTITY_RESET_LINK_PATH: '/reset-password',
        IDENTITY_REGISTRATION_ALLOWLIST: '',
      });
    if (app.name === 'trip-workspace-service')
      Object.assign(values, {
        TRIP_INVITATION_LINK_BASE_URL: deploymentOrigin,
        TRIP_OUTBOX_ENABLED: 'true',
        TRIP_MEMBERSHIP_LIFECYCLE_ENABLED: 'false',
      });
    if (app.name === 'finance-service')
      Object.assign(values, { MOMO_SANDBOX_MODE: 'disabled', FINANCE_OUTBOX_ENABLED: 'false' });
    if (app.name === 'automation-service')
      Object.assign(values, {
        // Verify the sending domain and supply a sending-only key separately.
        SMTP_HOST: production ? 'smtp.resend.com' : '',
        SMTP_PORT: production ? '465' : '587',
        SMTP_SECURE: String(production),
        SMTP_USER: production ? 'resend' : '',
        SMTP_PASSWORD: '',
        SMTP_REQUIRE_TLS: String(!production),
        SMTP_FROM: 'Wolfari <no-reply@' + new URL(deploymentOrigin).hostname + '>',
        PRICE_WATCH_WORKER_ENABLED: 'false',
        PRICE_WATCH_PROVIDER: production ? 'SEARCHAPI_GOOGLE_FLIGHTS' : 'TRAVELPAYOUTS_CACHE',
        TRAVELPAYOUTS_VND_VERIFIED: 'false',
        AUTOMATION_FINANCE_NOTIFICATION_ENABLED: 'false',
        AUTOMATION_DRESSCODE_NOTIFICATION_ENABLED: 'false',
      });
    if (production && app.name === 'travel-intelligence-service')
      Object.assign(values, { DSS_CAPABILITIES_ENABLED: 'false', DSS_ROUTE_FIXTURE: 'false' });
    if (['identity-service', 'finance-service', 'trip-workspace-service', 'travel-intelligence-service'].includes(app.name)) {
      values.MINIO_ACCESS_KEY = {
        'identity-service': 'wolfari_identity',
        'finance-service': 'wolfari_finance',
        'trip-workspace-service': 'wolfari_trip',
        'travel-intelligence-service': 'wolfari_travel',
      }[app.name];
      values.MINIO_SECRET_KEY = randomBytes(32).toString('hex');
    }
    await writeEnv(path, values);
  }
  await writeFile(
    resolve(directory, 'trial-instance.json'),
    JSON.stringify(
      {
        profile,
        project,
        origin: deploymentOrigin,
        createdAt: new Date().toISOString(),
      },
      null,
      2,
    ),
    { mode: 0o600 },
  );
  console.log(
    production
      ? 'Production config created. Registration closed. Set the Resend sending key or configure another SMTP relay, optional providers and private storage.'
      : 'Trial config generated. Fill SMTP/allowlist and provision MinIO app users. No secrets printed.',
  );
}
export async function checkMarker(directory) {
  const marker = JSON.parse(await readFile(resolve(directory, 'trial-instance.json'), 'utf8'));
  if (marker.profile === PRODUCTION_PROFILE && marker.project === productionProject) {
    publicOrigin(marker.origin);
    return marker;
  }
  if (marker.profile !== TRIAL_PROFILE || marker.project !== trialProject || marker.origin !== origin)
    throw new Error('WRONG_TRIAL_CONFIG');
  return marker;
}
// App startup must not read root infrastructure passwords. Pair validation is an
// operator preflight; services read only app configuration and the instance marker.
export async function readTrialApp(directory, app, marker = undefined) {
  const instance = marker ?? await checkMarker(directory);
  const values = await readEnv(resolve(directory, 'apps', app.name, '.env'));
  if (values.WOLFARI_DEPLOYMENT_PROFILE !== instance.profile || values.NODE_ENV !== 'production' ||
      values.WOLFARI_ISOLATED_ENV !== '1') throw new Error('DEPLOYMENT_PROFILE_MISMATCH:' + app.name);
  validateAppEnvironment(values, app.name);
  for (const key of ['WEB_ORIGIN', 'IDENTITY_LINK_BASE_URL', 'TRIP_INVITATION_LINK_BASE_URL']) {
    if (values[key] && values[key] !== instance.origin) throw new Error(`WRONG_PUBLIC_ORIGIN:${key}`);
  }
  if (values.PAYOS_RETURN_URL && instance.profile === PRODUCTION_PROFILE) {
    const url = values.PAYOS_RETURN_URL;
    if (!URL.canParse(url) || new URL(url).origin !== instance.origin ||
        !payosReturnTarget(payosReturnToken(url), instance.origin))
      throw new Error('WRONG_PUBLIC_ORIGIN:PAYOS_RETURN_URL');
  }
  return values;
}
export async function checkTrial(directory) {
  const marker = await checkMarker(directory);
  const configs = new Map();
  const paired = new Map();
  const infra = await readEnv(resolve(directory, '.env'));
  for (const key of [
    'POSTGRES_PASSWORD',
    'RABBITMQ_DEFAULT_PASS',
    'MINIO_ROOT_PASSWORD',
    ...services.map((service) => `${service.toUpperCase()}_DB_PASSWORD`),
  ]) {
    if (!infra[key] || infra[key].length < 32 || /change-me|replace-me/i.test(infra[key]))
      throw new Error(`INVALID_INFRA_SECRET:${key}`);
  }
  const ports = [
    'POSTGRES_PORT',
    'RABBITMQ_PORT',
    'RABBITMQ_MANAGEMENT_PORT',
    'MINIO_API_PORT',
    'MINIO_CONSOLE_PORT',
  ].map((key) => infra[key]);
  if (ports.some((port) => !/^\d+$/.test(port ?? '') || +port < 1024 || +port > 65535))
    throw new Error('INVALID_INFRA_PORT');
  for (const app of apps) {
    const values = await readTrialApp(directory, app, marker);
    ports.push(values[app.portKey]);
    const grpcKey = Object.keys(values).find((key) => key.endsWith('_GRPC_PORT'));
    if (grpcKey) ports.push(values[grpcKey]);
    for (const [key, value] of Object.entries(values)) {
      if (key.endsWith('_SECRET') && key !== 'MOMO_SECRET_KEY') {
        if (paired.has(key) && paired.get(key) !== value)
          throw new Error(`SECRET_PAIR_MISMATCH:${key}`);
        paired.set(key, value);
      }
    }
    if (app.service) {
      const url = new URL(values.DATABASE_URL);
      if (
        url.pathname !== `/${app.service}_db` ||
        decodeURIComponent(url.username) !== `${app.service}_app` ||
        infra[`${app.service.toUpperCase()}_DB_USER`] !== `${app.service}_app` ||
        decodeURIComponent(url.password) !== infra[`${app.service.toUpperCase()}_DB_PASSWORD`] ||
        url.port !== infra.POSTGRES_PORT
      )
        throw new Error(`DB_PAIR_MISMATCH:${app.service}`);
      await migrationFiles(app.service);
    }
    if (values.RABBITMQ_URL) {
      const broker = new URL(values.RABBITMQ_URL);
      if (
        broker.port !== infra.RABBITMQ_PORT ||
        decodeURIComponent(broker.username) !== infra.RABBITMQ_DEFAULT_USER ||
        decodeURIComponent(broker.password) !== infra.RABBITMQ_DEFAULT_PASS
      )
        throw new Error('BROKER_PAIR_MISMATCH');
    }
    if (values.MINIO_ENDPOINT && values.MINIO_ENDPOINT !== `127.0.0.1:${infra.MINIO_API_PORT}`)
      throw new Error('STORAGE_PORT_MISMATCH');
    if (
      values.MINIO_ACCESS_KEY &&
      (values.MINIO_ACCESS_KEY === infra.MINIO_ROOT_USER ||
        values.MINIO_SECRET_KEY === infra.MINIO_ROOT_PASSWORD)
    )
      throw new Error('MINIO_ROOT_CREDENTIALS_FORBIDDEN');
    configs.set(app.name, values);
  }
  const gateway = configs.get('api-gateway'), travel = configs.get('travel-intelligence-service'), trip = configs.get('trip-workspace-service');
  if (gateway.GATEWAY_TRAVEL_SECRET || travel.GATEWAY_TRAVEL_SECRET || travel.PLACE_SELECTION_SECRET || trip.PLACE_SELECTION_SECRET) {
    if (!gateway.GATEWAY_TRAVEL_SECRET || gateway.GATEWAY_TRAVEL_SECRET!==travel.GATEWAY_TRAVEL_SECRET || !travel.PLACE_SELECTION_SECRET || travel.PLACE_SELECTION_SECRET!==trip.PLACE_SELECTION_SECRET || !travel.TRAVEL_GRPC_PORT || !gateway.TRAVEL_GRPC_TARGET)
      throw new Error('PLACES_CONFIG_PAIR_INCOMPLETE');
  }
  if (marker.profile === PRODUCTION_PROFILE) {
    const finance = configs.get('finance-service');
    const automation = configs.get('automation-service');
    if (automation.PUSH_DELIVERY_ENABLED === 'true' &&
        !readPushScope(automation.PUSH_DELIVERY_MODE, automation.PUSH_TRIAL_USER_ID,
          automation.PUSH_TRIAL_STARTED_AT, automation.PUSH_DELIVERY_STARTED_AT))
      throw new Error('INVALID_PUSH_DELIVERY_SCOPE');
    const metricsUrl = automation.ADMIN_MINIO_METRICS_URL;
    const metricsToken = automation.ADMIN_MINIO_METRICS_TOKEN;
    if ((metricsUrl || metricsToken) &&
        (!isMinioMetricsEndpoint(metricsUrl) || new URL(metricsUrl).port !== infra.MINIO_API_PORT ||
          !metricsToken || !/^[A-Za-z0-9._~+/-]+=*$/.test(metricsToken) ||
          metricsToken === infra.MINIO_ROOT_PASSWORD || metricsToken === infra.MINIO_ROOT_USER))
      throw new Error('INVALID_ADMIN_MINIO_METRICS');
    if (finance.FINANCE_OUTBOX_ENABLED !== automation.AUTOMATION_FINANCE_NOTIFICATION_ENABLED)
      throw new Error('FINANCE_OUTBOX_PAIR_MISMATCH');
    if ((finance.PAYOS_MODE === 'live' || gateway.BANK_WEBHOOK_SEPAY_SECRET || gateway.BANK_WEBHOOK_SEPAY_API_KEY)
        && finance.FINANCE_OUTBOX_ENABLED !== 'true') throw new Error('PAYMENTS_REQUIRE_FINANCE_OUTBOX');
    const storage = [...configs.values()].filter((v) => v.MINIO_ACCESS_KEY);
    if (storage.length !== 4 || new Set(storage.map((v) => v.MINIO_ACCESS_KEY)).size !== 4 ||
        new Set(storage.map((v) => v.MINIO_SECRET_KEY)).size !== 4)
      throw new Error('MINIO_APP_CREDENTIALS_MUST_BE_INDEPENDENT');
    for (const mode of ['OSRM_URL', 'OSRM_WALKING_URL', 'OSRM_CYCLING_URL'])
      if (travel[mode]) ports.push(new URL(travel[mode]).port);
  }
  if (new Set(paired.values()).size !== paired.size)
    throw new Error('SERVICE_SECRETS_MUST_BE_INDEPENDENT');
  if (new Set(ports).size !== ports.length) throw new Error('TRIAL_PORT_COLLISION');
  if (configs.get('api-gateway').GATEWAY_PORT !== '3000')
    throw new Error('CADDY_GATEWAY_PORT_MISMATCH');
  for (const values of configs.values()) {
    for (const [prefix, appName] of Object.entries({
      IDENTITY: 'identity-service',
      TRIP: 'trip-workspace-service',
      TRAVEL: 'travel-intelligence-service',
      FINANCE: 'finance-service',
      AUTOMATION: 'automation-service',
    })) {
      const target = configs.get(appName);
      if (
        values[`${prefix}_GRPC_TARGET`] &&
        values[`${prefix}_GRPC_TARGET`] !== `127.0.0.1:${target[`${prefix}_GRPC_PORT`]}`
      )
        throw new Error(`GRPC_PORT_MISMATCH:${prefix}`);
      if (
        values[`${prefix}_HTTP_URL`] &&
        values[`${prefix}_HTTP_URL`] !== `http://127.0.0.1:${target[`${prefix}_PORT`]}`
      )
        throw new Error(`HTTP_PORT_MISMATCH:${prefix}`);
    }
  }
  return configs;
}
export function confirmStorage(configs, args) {
  const profile = configs.get('api-gateway')?.WOLFARI_DEPLOYMENT_PROFILE;
  const token = profile === PRODUCTION_PROFILE ? 'PROVISION_PRODUCTION_STORAGE'
    : profile === TRIAL_PROFILE ? 'PROVISION_TRIAL_STORAGE' : undefined;
  if (!token || args.length !== 1 || args[0] !== token)
    throw new Error('EXPLICIT_PROVISION_CONFIRMATION_REQUIRED');
}
export function composeArgs(directory, rest, project = trialProject) {
  if (![trialProject, productionProject].includes(project)) throw new Error('UNKNOWN_PROJECT');
  return [
    'compose',
    '--project-name',
    project,
    '--env-file',
    resolve(directory, '.env'),
    '-f',
    resolve(root, 'infrastructure/docker-compose.yml'),
    '-f',
    resolve(root, 'deployment/compose.trial.yml'),
    ...rest,
  ];
}
function run(command, args, env = process.env) {
  return new Promise((done, reject) => {
    const child = spawn(command, args, { cwd: root, env, stdio: 'inherit', windowsHide: true });
    child.on('error', reject);
    child.on('exit', (code) =>
      code === 0 ? done() : reject(new Error(`TRIAL_COMMAND_FAILED:${code}`)),
    );
  });
}
export class HealthFailure extends Error {
  constructor(service, endpoint, code) {
    super(`HEALTH_FAILED:${service}:${endpoint}:${code}`);
  }
}

async function checkHealth(directory) {
  const configs = new Map();
  const checked = new Set();
  for (const app of apps) {
    try {
      configs.set(app.name, await readTrialApp(directory, app));
    } catch {
      throw new HealthFailure(app.name, 'config', 'INVALID_CONFIG');
    }
  }
  for (const app of apps) {
    for (const endpoint of healthEndpoints(app.name)) {
      const result = await probeHealth(app.name, configs.get(app.name)[app.portKey], endpoint);
      if (!result.ok) throw new HealthFailure(app.name, endpoint, result.code);
      checked.add(app.name + '/' + endpoint);
    }
  }
  // A partial or empty inventory must never yield a successful preflight.
  if (checked.size !== 14) throw new Error('INCOMPLETE_HEALTH_CHECKS');
  console.log('PASS app health; still verify SMTP delivery, storage permissions and public HTTPS');
}

export async function main(args = process.argv.slice(2)) {
  const [command, ...rest] = args;
  const directory = configDirectory();
  if (command === 'init') {
    if (!rest.length) return initTrial(directory);
    if (rest.length !== 3 || rest[0] !== '--production' || rest[1] !== '--origin')
      throw new Error('EXPECTED_PRODUCTION_ORIGIN');
    return initTrial(directory, { production: true, publicUrl: rest[2] });
  }
  if (command === 'compose') {
    const allowed = ['up', 'ps', 'logs', 'stop', 'start', 'config', 'build'];
    if (
      !allowed.includes(rest[0]) ||
      (rest[0] === 'config' && (rest.length !== 2 || rest[1] !== '--quiet')) ||
      rest.some((value) => ['--volumes', '-v', '--remove-orphans'].includes(value))
    )
      throw new Error('UNSAFE_COMPOSE_COMMAND');
    // Build/start infrastructure before credentials can be tested, but require ownership marker.
    const marker = await checkMarker(directory);
    const env = Object.fromEntries(Object.entries(process.env).filter(
      ([key]) => !/^(?:POSTGRES_|IDENTITY_DB_|TRIP_DB_|TRAVEL_DB_|FINANCE_DB_|AUTOMATION_DB_|RABBITMQ_|MINIO_|COMPOSE_)/i.test(key),
    ));
    return run('docker', composeArgs(directory, rest, marker.project), env);
  }
  if (command === 'start') {
    const app = apps.find((item) => item.name === rest[0]);
    if (!app || rest.length !== 1) throw new Error('UNKNOWN_APP');
    const values = await readTrialApp(directory, app);
    const child = spawn(process.execPath, [resolve(root, 'apps', app.name, 'dist/main.js')], {
      cwd: root,
      env: appEnvironment(app, values),
      stdio: 'inherit',
    });
    process.on('SIGTERM', () => child.kill('SIGTERM'));
    process.on('SIGINT', () => child.kill('SIGINT'));
    child.on('error', () => {
      process.exitCode = 1;
    });
    child.on('exit', (code) => {
      process.exitCode = code ?? 1;
    });
    return;
  }
  if (rest.length || !['check', 'migrate', 'health'].includes(command)) throw new Error('UNKNOWN_TRIAL_COMMAND');
  if (command === 'health') return checkHealth(directory);
  const configs = await checkTrial(directory);
  if (command === 'check') {
    const identity = configs.get('identity-service');
    console.log(`PASS ${identity.WOLFARI_DEPLOYMENT_PROFILE} config, paired secrets and migration checksums. Registration: ${identity.IDENTITY_REGISTRATION_MODE ?? 'allowlist'}.`);
    return;
  }
  if (command === 'migrate') {
    const targets = await databaseTargets(services, (service) => {
      const app = apps.find((item) => item.service === service);
      return configs.get(app.name).DATABASE_URL;
    });
    await migrateAll(targets);
    return;
  }
  throw new Error('UNKNOWN_TRIAL_COMMAND');
}
if (isEntrypoint(import.meta)) {
  main().catch((error) => {
    console.error(
      /^(Invalid (trial|production) configuration: [A-Z_]+|[A-Z_]+(?::[\w-]+)*)$/.test(error.message)
        ? error.message
        : 'Trial operation failed; inspect configuration locally without printing secrets.',
    );
    process.exitCode = 1;
  });
}
