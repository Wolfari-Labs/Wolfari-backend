import { readFile, writeFile, appendFile, mkdir } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';
import { randomBytes, generateKeyPairSync } from 'node:crypto';

export const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const services = ['identity', 'trip', 'travel', 'finance', 'automation'];
export const appNames = {
  identity: 'identity-service',
  trip: 'trip-workspace-service',
  travel: 'travel-intelligence-service',
  finance: 'finance-service',
  automation: 'automation-service',
};
export const apps = [
  { name: 'api-gateway', portKey: 'GATEWAY_PORT', port: 3000 },
  ...services.map((service, i) => ({
    name: appNames[service],
    service,
    portKey: `${service.toUpperCase()}_PORT`,
    port: 3101 + i,
  })),
  { name: 'export-worker', portKey: 'EXPORT_WORKER_PORT', port: 3106 },
];

export async function readEnv(path, { optional = false } = {}) {
  try {
    return parseEnv(await readFile(path, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT' && optional) return {};
    if (error.code === 'ENOENT') throw new Error(`Thiếu cấu hình ${path}; chạy pnpm env:init.`);
    throw error;
  }
}

export function validateInfra(env) {
  for (const service of services) {
    if (env[`${service.toUpperCase()}_DB_USER`] !== `${service}_app`)
      throw new Error(`Role ${service} phải là ${service}_app theo V001.`);
  }
  for (const key of [
    'POSTGRES_PASSWORD',
    'RABBITMQ_DEFAULT_PASS',
    'MINIO_ROOT_PASSWORD',
    ...services.map((s) => `${s.toUpperCase()}_DB_PASSWORD`),
  ]) {
    if (!env[key] || env[key].startsWith('change-me'))
      throw new Error(`Cần cấu hình secret hợp lệ cho ${key}.`);
  }
  for (const key of [
    'POSTGRES_PORT',
    'RABBITMQ_PORT',
    'RABBITMQ_MANAGEMENT_PORT',
    'MINIO_API_PORT',
    'MINIO_CONSOLE_PORT',
    'MAILPIT_SMTP_PORT',
    'MAILPIT_UI_PORT',
  ]) {
    if (!/^\d+$/.test(env[key] ?? '') || +env[key] < 1024 || +env[key] > 65535)
      throw new Error(`Cổng không hợp lệ: ${key}.`);
  }
  return env;
}

export function databaseUrl(env, service) {
  const url = new URL(`postgresql://127.0.0.1:${env.POSTGRES_PORT}/${service}_db`);
  url.username = `${service}_app`;
  url.password = env[`${service.toUpperCase()}_DB_PASSWORD`];
  return url.href;
}

// A local developer may already keep the Web client in the root .env. Select a
// single source so a partially configured app can never borrow a different secret.
export async function localGoogleOAuth(appValues, loadRoot = () => readEnv(resolve(root, '.env'), { optional: true })) {
  const keys = ['GOOGLE_OAUTH_CLIENT_ID', 'GOOGLE_OAUTH_CLIENT_SECRET', 'GOOGLE_OAUTH_REDIRECT_URIS'];
  const source = Object.keys(appValues).some(key => key.startsWith('GOOGLE_OAUTH_') && appValues[key])
    ? appValues
    : await loadRoot();
  return Object.fromEntries(keys.filter(key => source[key] !== undefined).map(key => [key, source[key]]));
}

export function appEnvironment(app, values, inherited = process.env) {
  // Retain OS/tooling variables, never another app's credentials or Node injection flags.
  const clean = Object.fromEntries(
    Object.entries(inherited).filter(
      ([key]) =>
        (values.NODE_ENV !== 'production' ||
          /^(PATH|HOME|TMP|TMPDIR|TEMP|SystemRoot|WINDIR|LANG|LC_ALL|TZ|USERPROFILE)$/i.test(key)) &&
        !/^(DRESSCODE_|BANK_WEBHOOK_|GEOAPIFY_|GOOGLE_OAUTH_|TRAVELPAYOUTS_|SEARCHAPI_|OSRM_|DSS_ROUTE_FIXTURE$|DSS_CAPABILITIES_ENABLED$|PLACE_SELECTION_|PRICE_WATCH_|DATABASE_|PG|POSTGRES_|IDENTITY_|TRIP_|TRAVEL_|FINANCE_|AUTOMATION_|RABBITMQ_|MINIO_|ADMIN_MINIO_|PUSH_|EXPO_PUSH_|MOMO_|PAYOS_|GATEWAY_|SMTP_|WOLFARI_|(?:ADMIN_)?WEB_ORIGIN$|NODE_OPTIONS$|EXPORT_WORKER_PORT$)/i.test(
          key,
        ),
    ),
  );
  const identityKeys = [
    'IDENTITY_ACCESS_PRIVATE_KEY',
    'IDENTITY_ACCESS_PUBLIC_KEY',
    'IDENTITY_TOKEN_KEY',
    'GATEWAY_IDENTITY_SECRET',
    'AUTOMATION_IDENTITY_SECRET',
    'TRIP_IDENTITY_SECRET',
    'FINANCE_IDENTITY_SECRET',
    'TRAVEL_IDENTITY_SECRET',
    'EXPORT_IDENTITY_SECRET',
    'IDENTITY_GRPC_PORT',
    'RABBITMQ_URL',
    'MINIO_ENDPOINT',
    'MINIO_ACCESS_KEY',
    'MINIO_SECRET_KEY',
    'IDENTITY_LINK_BASE_URL',
    'IDENTITY_VERIFY_LINK_PATH',
    'IDENTITY_RESET_LINK_PATH',
    'IDENTITY_REGISTRATION_ALLOWLIST',
    'IDENTITY_REGISTRATION_MODE',
    'GOOGLE_OAUTH_CLIENT_ID',
    'GOOGLE_OAUTH_CLIENT_SECRET',
    'GOOGLE_OAUTH_REDIRECT_URIS',
    'GOOGLE_OAUTH_TOKEN_URL',
    'GOOGLE_OAUTH_CERTS_URL',
    'WEB_ORIGIN',
  ];
  const tripKeys = [
    'DRESSCODE_FEEDBACK_SECRET',
    'PLACE_SELECTION_SECRET',
    'MINIO_ENDPOINT', 'MINIO_ACCESS_KEY', 'MINIO_SECRET_KEY',
    'TRIP_MEMBERSHIP_LIFECYCLE_ENABLED',
    'FINANCE_GRPC_TARGET',
    'TRIP_FINANCE_SECRET',
    'TRIP_INVITATION_TOKEN_KEY',
    'TRIP_INVITATION_LINK_BASE_URL',
    'IDENTITY_GRPC_TARGET',
    'TRIP_IDENTITY_SECRET',
    'RABBITMQ_URL',
    'TRIP_OUTBOX_ENABLED',
    'GATEWAY_TRIP_SECRET',
    'FINANCE_TRIP_SECRET',
    'TRAVEL_TRIP_SECRET',
    'AUTOMATION_TRIP_SECRET',
    'TRIP_GRPC_PORT',
    'TRAVEL_GRPC_TARGET',
    'TRIP_TRAVEL_SECRET',
  ];
  const gatewayKeys = [
    'GATEWAY_TRAVEL_SECRET',
    'TRAVEL_GRPC_TARGET',
    'FINANCE_GRPC_TARGET',
    'GATEWAY_FINANCE_SECRET',
    'IDENTITY_HTTP_URL',
    'TRAVEL_HTTP_URL',
    'IDENTITY_GRPC_TARGET',
    'GATEWAY_IDENTITY_SECRET',
    'TRIP_HTTP_URL',
    'FINANCE_HTTP_URL',
    'AUTOMATION_HTTP_URL',
    'TRIP_GRPC_TARGET',
    'GATEWAY_TRIP_SECRET',
    'AUTOMATION_GRPC_TARGET',
    'GATEWAY_AUTOMATION_SECRET',
    'GATEWAY_CSRF_KEY',
    'WEB_ORIGIN',
    'GATEWAY_LOCAL_RATE_LIMIT_MULTIPLIER',
    'GATEWAY_ADMIN_ENABLED',
    'ADMIN_WEB_ORIGIN',
    'BANK_WEBHOOK_SEPAY_SECRET',
    'BANK_WEBHOOK_SEPAY_API_KEY',
  ];
  const automationKeys = [
    'AUTOMATION_DRESSCODE_NOTIFICATION_ENABLED',
    'PRICE_WATCH_PROVIDER',
    'TRAVELPAYOUTS_TOKEN',
    'SEARCHAPI_API_KEY',
    'TRAVELPAYOUTS_VND_VERIFIED',
    'REMINDER_WORKER_ENABLED',
    'PUSH_DELIVERY_ENABLED',
    'PUSH_DELIVERY_MODE',
    'PUSH_DELIVERY_STARTED_AT',
    'PUSH_TRIAL_USER_ID',
    'PUSH_TRIAL_STARTED_AT',
    'EXPO_PUSH_ACCESS_TOKEN',
    'ADMIN_MINIO_METRICS_URL',
    'ADMIN_MINIO_METRICS_TOKEN',
    'AUTOMATION_FINANCE_NOTIFICATION_ENABLED',
    'AUTOMATION_FINANCE_REMINDER_POLL_MS',
    'AUTOMATION_FINANCE_SECRET',
    'FINANCE_GRPC_TARGET',
    'AUTOMATION_GRPC_PORT',
    'GATEWAY_AUTOMATION_SECRET',
    'AUTOMATION_CURSOR_SECRET',
    'PRICE_WATCH_WORKER_ENABLED',
    'PRICE_WATCH_WORKER_POLL_MS',
    'PRICE_WATCH_WORKER_BATCH_SIZE',
    'PRICE_WATCH_ATTEMPT_LEASE_MS',
    'PRICE_WATCH_PROVIDER_TIMEOUT_MS',
    'IDENTITY_GRPC_TARGET',
    'AUTOMATION_IDENTITY_SECRET',
    'TRIP_GRPC_TARGET',
    'AUTOMATION_TRIP_SECRET',
    'RABBITMQ_URL',
    'SMTP_HOST',
    'SMTP_PORT',
    'SMTP_SECURE',
    'SMTP_REQUIRE_TLS',
    'SMTP_USER',
    'SMTP_PASSWORD',
    'SMTP_FROM',
  ];
  const financeKeys = [
    'FINANCE_OUTBOX_ENABLED',
    'FINANCE_RECEIPT_CONCURRENCY',
    'RABBITMQ_URL',
    'AUTOMATION_FINANCE_SECRET',
    'MINIO_ENDPOINT',
    'MINIO_ACCESS_KEY',
    'MINIO_SECRET_KEY',
    'FINANCE_GRPC_PORT',
    'GATEWAY_FINANCE_SECRET',
    'TRIP_GRPC_TARGET',
    'FINANCE_TRIP_SECRET',
    'TRIP_FINANCE_SECRET',
    'MOMO_SANDBOX_MODE',
    'MOMO_PARTNER_CODE',
    'MOMO_ACCESS_KEY',
    'MOMO_SECRET_KEY',
    'MOMO_CREATE_URL',
    'MOMO_QUERY_URL',
    'MOMO_REDIRECT_URL',
    'MOMO_IPN_URL',
    'MOMO_CHECKOUT_MODE',
    'MOMO_CHECKOUT_PARTNER_CODE',
    'MOMO_CHECKOUT_ACCESS_KEY',
    'MOMO_CHECKOUT_SECRET_KEY',
    'PAYOS_MODE',
    'PAYOS_CLIENT_ID',
    'PAYOS_API_KEY',
    'PAYOS_CHECKSUM_KEY',
    'PAYOS_BANK_CODE',
    'PAYOS_ACCOUNT_NUMBER',
    'PAYOS_RETURN_URL',
  ];
  const travelKeys = [
    'TRIP_GRPC_TARGET',
    'TRAVEL_TRIP_SECRET',
    'TRAVEL_GRPC_PORT',
    'GATEWAY_TRAVEL_SECRET',
    'PLACE_SELECTION_SECRET',
    'GEOAPIFY_API_KEY',
    'TRIP_TRAVEL_SECRET',
    'OPEN_METEO_URL',
    'OPEN_METEO_ARCHIVE_URL',
    'TRAVEL_WEATHER_MOCK',
    'OSRM_URL',
    'OSRM_WALKING_URL',
    'OSRM_CYCLING_URL',
    'DSS_BOUNDARY_DIR',
    'DSS_CAPABILITIES_ENABLED',
    'DSS_ROUTE_FIXTURE',
    'OSRM_DRIVING_GRAPH_REVISION',
    'OSRM_DRIVING_PROFILE_REVISION',
    'OSRM_WALKING_GRAPH_REVISION',
    'OSRM_WALKING_PROFILE_REVISION',
    'OSRM_CYCLING_GRAPH_REVISION',
    'OSRM_CYCLING_PROFILE_REVISION',
    'OSRM_PUBLIC_DEMO',
    'OSRM_USER_AGENT',
    // POI-IMAGES: licensed POI photos are stored in MinIO (bucket wolfari-poi-images).
    'MINIO_ENDPOINT',
    'MINIO_ACCESS_KEY',
    'MINIO_SECRET_KEY',
  ];
  const allowed = [
    'NODE_ENV',
    'WOLFARI_ISOLATED_ENV',
    'WOLFARI_DEPLOYMENT_PROFILE',
    app.portKey,
    ...(app.service
      ? [
          'DATABASE_URL',
          'DATABASE_POOL_MAX',
          'DATABASE_CONNECT_TIMEOUT_MS',
          'DATABASE_IDLE_TIMEOUT_MS',
          'DATABASE_STATEMENT_TIMEOUT_MS',
        ]
      : []),
    ...(app.name === 'identity-service'
      ? identityKeys
      : app.name === 'trip-workspace-service'
        ? tripKeys
        : app.name === 'api-gateway'
          ? gatewayKeys
          : app.name === 'automation-service'
            ? automationKeys
            : app.name === 'finance-service'
              ? financeKeys
              : app.name === 'travel-intelligence-service'
                ? travelKeys
                : []),
  ];
  for (const key of allowed) if (values[key] !== undefined) clean[key] = values[key];
  return clean;
}

export async function initEnvironment(
  base = root,
  { target = base, rootOverrides = {}, appOverrides = {} } = {},
) {
  let template = await readFile(resolve(base, '.env.example'), 'utf8');
  template = template.replace(/change-me-[\w-]+/g, () => randomBytes(24).toString('hex'));
  template +=
    '\n' +
    Object.entries(rootOverrides)
      .map(([key, value]) => `${key}=${value}`)
      .join('\n') +
    '\n';
  await createOnce(resolve(target, '.env'), template);
  const rootPath = resolve(target, '.env');
  const existingRoot = await readEnv(rootPath);
  if (
    Boolean(existingRoot.IDENTITY_ACCESS_PRIVATE_KEY) !==
    Boolean(existingRoot.IDENTITY_ACCESS_PUBLIC_KEY)
  ) {
    throw new Error(
      'Identity signing key pair is incomplete; restore the missing key instead of rotating only one half.',
    );
  }
  const pair = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const defaults = {
    MAILPIT_SMTP_PORT: '1025',
    MAILPIT_UI_PORT: '8025',
    GATEWAY_IDENTITY_SECRET: randomBytes(32).toString('hex'),
    GATEWAY_TRIP_SECRET: randomBytes(32).toString('hex'),
    GATEWAY_TRAVEL_SECRET: randomBytes(32).toString('hex'),
    PLACE_SELECTION_SECRET: randomBytes(32).toString('hex'),
    GATEWAY_AUTOMATION_SECRET: randomBytes(32).toString('hex'),
    GATEWAY_FINANCE_SECRET: randomBytes(32).toString('hex'),
    AUTOMATION_FINANCE_SECRET: randomBytes(32).toString('hex'),
    FINANCE_TRIP_SECRET: randomBytes(32).toString('hex'),
    TRIP_FINANCE_SECRET: randomBytes(32).toString('hex'),
    TRAVEL_TRIP_SECRET: randomBytes(32).toString('hex'),
    TRIP_TRAVEL_SECRET: randomBytes(32).toString('hex'),
    AUTOMATION_TRIP_SECRET: randomBytes(32).toString('hex'),
    AUTOMATION_IDENTITY_SECRET: randomBytes(32).toString('hex'),
    TRIP_IDENTITY_SECRET: randomBytes(32).toString('hex'),
    FINANCE_IDENTITY_SECRET: randomBytes(32).toString('hex'),
    TRAVEL_IDENTITY_SECRET: randomBytes(32).toString('hex'),
    EXPORT_IDENTITY_SECRET: randomBytes(32).toString('hex'),
    GATEWAY_CSRF_KEY: randomBytes(32).toString('hex'),
    IDENTITY_TOKEN_KEY: randomBytes(32).toString('hex'),
    TRIP_INVITATION_TOKEN_KEY: randomBytes(32).toString('hex'),
    AUTOMATION_CURSOR_SECRET: randomBytes(32).toString('hex'),
    IDENTITY_ACCESS_PRIVATE_KEY: pair.privateKey
      .export({ type: 'pkcs8', format: 'der' })
      .toString('base64'),
    IDENTITY_ACCESS_PUBLIC_KEY: pair.publicKey
      .export({ type: 'spki', format: 'der' })
      .toString('base64'),
  };
  const missing = Object.entries(defaults).filter(([key]) => !existingRoot[key]);
  if (missing.length)
    await appendFile(
      rootPath,
      `\n${missing.map(([key, value]) => `${key}=${value}`).join('\n')}\n`,
    );
  const infra = validateInfra(await readEnv(rootPath));
  const shared = await readEnv(rootPath);
  for (const app of apps) {
    let content = await readFile(resolve(base, 'apps', app.name, '.env.example'), 'utf8');
    if (app.service)
      content = content.replace('DATABASE_URL=', `DATABASE_URL=${databaseUrl(infra, app.service)}`);
    content +=
      '\n' +
      Object.entries(appOverrides[app.name] ?? {})
        .map(([key, value]) => `${key}=${value}`)
        .join('\n') +
      '\n';
    const path = resolve(target, 'apps', app.name, '.env');
    await createOnce(path, content);
    await enforceOverrides(path, appOverrides[app.name] ?? {});
    const runtime =
      app.name === 'identity-service'
        ? {
            IDENTITY_GRPC_PORT: '3201',
            IDENTITY_ACCESS_PRIVATE_KEY: shared.IDENTITY_ACCESS_PRIVATE_KEY,
            IDENTITY_ACCESS_PUBLIC_KEY: shared.IDENTITY_ACCESS_PUBLIC_KEY,
            IDENTITY_TOKEN_KEY: shared.IDENTITY_TOKEN_KEY,
            GATEWAY_IDENTITY_SECRET: shared.GATEWAY_IDENTITY_SECRET,
            AUTOMATION_IDENTITY_SECRET: shared.AUTOMATION_IDENTITY_SECRET,
            TRIP_IDENTITY_SECRET: shared.TRIP_IDENTITY_SECRET,
            FINANCE_IDENTITY_SECRET: shared.FINANCE_IDENTITY_SECRET,
            TRAVEL_IDENTITY_SECRET: shared.TRAVEL_IDENTITY_SECRET,
            EXPORT_IDENTITY_SECRET: shared.EXPORT_IDENTITY_SECRET,
            RABBITMQ_URL: brokerUrl(shared),
            MINIO_ENDPOINT: `127.0.0.1:${shared.MINIO_API_PORT}`,
            MINIO_ACCESS_KEY: shared.MINIO_ROOT_USER,
            MINIO_SECRET_KEY: shared.MINIO_ROOT_PASSWORD,
            IDENTITY_LINK_BASE_URL: 'http://127.0.0.1:3000',
          }
        : app.name === 'trip-workspace-service'
          ? {
              TRIP_GRPC_PORT: '3202',
              PLACE_SELECTION_SECRET: shared.PLACE_SELECTION_SECRET,
              TRIP_INVITATION_TOKEN_KEY: shared.TRIP_INVITATION_TOKEN_KEY,
              TRIP_MEMBERSHIP_LIFECYCLE_ENABLED: 'false',
              FINANCE_GRPC_TARGET: '127.0.0.1:3204',
              TRIP_FINANCE_SECRET: shared.TRIP_FINANCE_SECRET,
              TRIP_INVITATION_LINK_BASE_URL: 'http://127.0.0.1:3000',
              IDENTITY_GRPC_TARGET: '127.0.0.1:3201',
              TRIP_IDENTITY_SECRET: shared.TRIP_IDENTITY_SECRET,
              RABBITMQ_URL: brokerUrl(shared),
              GATEWAY_TRIP_SECRET: shared.GATEWAY_TRIP_SECRET,
              FINANCE_TRIP_SECRET: shared.FINANCE_TRIP_SECRET,
              TRAVEL_TRIP_SECRET: shared.TRAVEL_TRIP_SECRET,
              AUTOMATION_TRIP_SECRET: shared.AUTOMATION_TRIP_SECRET,
              // FR-DS01: Trip asks Travel for recommendations with its own secret.
              TRAVEL_GRPC_TARGET: '127.0.0.1:3203',
              TRIP_TRAVEL_SECRET: shared.TRIP_TRAVEL_SECRET,
              // Trip covers and dress-code reference images are private MinIO objects.
              MINIO_ENDPOINT: `127.0.0.1:${shared.MINIO_API_PORT}`,
              MINIO_ACCESS_KEY: shared.MINIO_ROOT_USER,
              MINIO_SECRET_KEY: shared.MINIO_ROOT_PASSWORD,
            }
          : app.name === 'api-gateway'
            ? {
                IDENTITY_HTTP_URL: `http://127.0.0.1:${appPort(target, 'identity-service', 'IDENTITY_PORT', 3101)}`,
                IDENTITY_GRPC_TARGET: '127.0.0.1:3201',
                GATEWAY_IDENTITY_SECRET: shared.GATEWAY_IDENTITY_SECRET,
                TRIP_HTTP_URL: `http://127.0.0.1:${appPort(target, 'trip-workspace-service', 'TRIP_PORT', 3102)}`,
                TRAVEL_HTTP_URL: `http://127.0.0.1:${appPort(target, 'travel-intelligence-service', 'TRAVEL_PORT', 3103)}`,
                FINANCE_HTTP_URL: `http://127.0.0.1:${appPort(target, 'finance-service', 'FINANCE_PORT', 3104)}`,
                AUTOMATION_HTTP_URL: `http://127.0.0.1:${appPort(target, 'automation-service', 'AUTOMATION_PORT', 3105)}`,
                TRAVEL_GRPC_TARGET: '127.0.0.1:3203',
                GATEWAY_TRAVEL_SECRET: shared.GATEWAY_TRAVEL_SECRET,
                TRIP_GRPC_TARGET: '127.0.0.1:3202',
                GATEWAY_TRIP_SECRET: shared.GATEWAY_TRIP_SECRET,
                AUTOMATION_GRPC_TARGET: '127.0.0.1:3205',
                GATEWAY_AUTOMATION_SECRET: shared.GATEWAY_AUTOMATION_SECRET,
                GATEWAY_CSRF_KEY: shared.GATEWAY_CSRF_KEY,
                FINANCE_GRPC_TARGET: '127.0.0.1:3204',
                GATEWAY_FINANCE_SECRET: shared.GATEWAY_FINANCE_SECRET,
                WEB_ORIGIN: 'http://127.0.0.1:3000',
              }
            : app.name === 'automation-service'
              ? {
                  AUTOMATION_GRPC_PORT: '3205',
                  FINANCE_GRPC_TARGET: '127.0.0.1:3204',
                  AUTOMATION_FINANCE_SECRET: shared.AUTOMATION_FINANCE_SECRET,
                  GATEWAY_AUTOMATION_SECRET: shared.GATEWAY_AUTOMATION_SECRET,
                  AUTOMATION_CURSOR_SECRET: shared.AUTOMATION_CURSOR_SECRET,
                  REMINDER_WORKER_ENABLED: 'false',
                  PUSH_DELIVERY_ENABLED: 'false',
                  PRICE_WATCH_WORKER_ENABLED: 'false',
                  PRICE_WATCH_WORKER_POLL_MS: '1000',
                  PRICE_WATCH_WORKER_BATCH_SIZE: '20',
                  PRICE_WATCH_ATTEMPT_LEASE_MS: '30000',
                  PRICE_WATCH_PROVIDER_TIMEOUT_MS: '5000',
                  AUTOMATION_IDENTITY_SECRET: shared.AUTOMATION_IDENTITY_SECRET,
                  IDENTITY_GRPC_TARGET: '127.0.0.1:3201',
                  TRIP_GRPC_TARGET: '127.0.0.1:3202',
                  AUTOMATION_TRIP_SECRET: shared.AUTOMATION_TRIP_SECRET,
                  RABBITMQ_URL: brokerUrl(shared),
                  SMTP_HOST: '127.0.0.1',
                  SMTP_PORT: shared.MAILPIT_SMTP_PORT ?? '1025',
                }
              : app.name === 'finance-service'
                ? {
                    TRIP_GRPC_TARGET: '127.0.0.1:3202',
                    FINANCE_TRIP_SECRET: shared.FINANCE_TRIP_SECRET,
                    FINANCE_GRPC_PORT: '3204',
                    FINANCE_OUTBOX_ENABLED: 'false',
                    RABBITMQ_URL: brokerUrl(shared),
                    MINIO_ENDPOINT: `127.0.0.1:${shared.MINIO_API_PORT}`,
                    MINIO_ACCESS_KEY: shared.MINIO_ROOT_USER,
                    MINIO_SECRET_KEY: shared.MINIO_ROOT_PASSWORD,
                    GATEWAY_FINANCE_SECRET: shared.GATEWAY_FINANCE_SECRET,
                    AUTOMATION_FINANCE_SECRET: shared.AUTOMATION_FINANCE_SECRET,
                    TRIP_FINANCE_SECRET: shared.TRIP_FINANCE_SECRET,
                  }
                : app.name === 'travel-intelligence-service'
                  ? {
                      TRAVEL_GRPC_PORT: '3203',
                      GATEWAY_TRAVEL_SECRET: shared.GATEWAY_TRAVEL_SECRET,
                      PLACE_SELECTION_SECRET: shared.PLACE_SELECTION_SECRET,
                      TRIP_GRPC_TARGET: '127.0.0.1:3202',
                      TRAVEL_TRIP_SECRET: shared.TRAVEL_TRIP_SECRET,
                      TRIP_TRAVEL_SECRET: shared.TRIP_TRAVEL_SECRET,
                      // FR-TI01: Open-Meteo free API (non-commercial, no key).
                      OPEN_METEO_URL: 'https://api.open-meteo.com/v1/',
                      // Past days (a finished trip's recap) come from the historical archive.
                      OPEN_METEO_ARCHIVE_URL: 'https://archive-api.open-meteo.com/v1/',
                      TRAVEL_WEATHER_MOCK: 'false',
                      MINIO_ENDPOINT: `127.0.0.1:${shared.MINIO_API_PORT}`,
                      MINIO_ACCESS_KEY: shared.MINIO_ROOT_USER,
                      MINIO_SECRET_KEY: shared.MINIO_ROOT_PASSWORD,
                    }
                  : {};
    const current = await readEnv(path);
    const additions = Object.entries(runtime).filter(([key]) => !current[key]);
    if (additions.length)
      await appendFile(
        path,
        `\n${additions.map(([key, value]) => `${key}=${value}`).join('\n')}\n`,
      );
    const existing = await readEnv(path);
    if (app.service && existing.DATABASE_URL !== databaseUrl(infra, app.service)) {
      throw new Error(
        `Cấu hình ${app.name} khác root .env; giữ nguyên file, cần đồng bộ credential/cổng thủ công.`,
      );
    }
  }
}

export async function initLocalEnvironment({ target = root, searchApiKey } = {}) {
  await initEnvironment(root, { target });
  return configureLocalFlightPriceWatch(target, { duringInit: true, searchApiKey });
}

export async function configureLocalFlightPriceWatch(base = root, { duringInit = false, searchApiKey } = {}) {
  const path = resolve(base, 'apps', appNames.automation, '.env');
  const env = await readEnv(path);
  const provider = env.PRICE_WATCH_PROVIDER?.trim();
  const searchProvider = 'SEARCHAPI_GOOGLE_FLIGHTS';
  // With no explicit provider the worker already prefers an existing Travelpayouts token.
  const usesAnotherProvider = provider ? provider !== searchProvider : Boolean(env.TRAVELPAYOUTS_TOKEN?.trim());
  if (duringInit && (env.NODE_ENV === 'production' || usesAnotherProvider)) return false;

  const savedKey = env.SEARCHAPI_API_KEY?.trim();
  const key = savedKey || searchApiKey?.trim();
  if (!key) {
    if (duringInit) return false;
    throw new Error('Điền SEARCHAPI_API_KEY trong apps/automation-service/.env rồi chạy lại pnpm price-watch:setup.');
  }
  // A shell-supplied bearer token is written as a single unquoted dotenv value.
  if (!savedKey && !/^[A-Za-z0-9._~+/-]+=*$/.test(key)) {
    throw new Error('SEARCHAPI_API_KEY trong môi trường phải là một bearer token hợp lệ.');
  }
  // Re-running env:init preserves a manually paused worker for an explicitly selected provider.
  const enableWorker = !duringInit || !provider;
  await enforceOverrides(path, {
    ...(!savedKey && { SEARCHAPI_API_KEY: key }),
    PRICE_WATCH_PROVIDER: searchProvider,
    ...(enableWorker && { PRICE_WATCH_WORKER_ENABLED: 'true' }),
  });
  return enableWorker || env.PRICE_WATCH_WORKER_ENABLED === 'true';
}

function appPort(base, name, portKey, fallback) {
  try {
    return parseEnv(readFileSync(resolve(base, 'apps', name, '.env'), 'utf8'))[portKey] ?? fallback;
  } catch {
    return fallback;
  }
}
function brokerUrl(env) {
  const url = new URL(`amqp://127.0.0.1:${env.RABBITMQ_PORT}`);
  url.username = env.RABBITMQ_DEFAULT_USER;
  url.password = env.RABBITMQ_DEFAULT_PASS;
  return url.href;
}

/**
 * Only pass values suitable for an unquoted, single-line dotenv assignment.
 */
async function enforceOverrides(path, overrides) {
  const current = await readEnv(path);
  const changed = Object.entries(overrides).filter(([key, value]) => current[key] !== value);
  if (!changed.length) return;
  let text = await readFile(path, 'utf8');
  for (const [key, value] of changed) {
    const line = new RegExp(`^[\\t ]*(?:export[\\t ]+)?${key}[\\t ]*=.*$`, 'gm');
    text = text.match(line)
      ? text.replace(line, () => `${key}=${value}`)
      : `${text.endsWith('\n') ? text : `${text}\n`}${key}=${value}\n`;
  }
  await writeFile(path, text, { mode: 0o600 });
}

async function createOnce(path, content) {
  await mkdir(dirname(path), { recursive: true });
  try {
    await writeFile(path, content, { flag: 'wx', mode: 0o600 });
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
  }
}
