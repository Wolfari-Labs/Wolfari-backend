import { createPrivateKey, createPublicKey } from 'node:crypto';
import { isAbsolute } from 'node:path';
import type { AppName } from './environment';
import { findVietQrBank } from './vietqr-banks';
import { isPayosReturnUrl } from './payos-return';

type Values = Record<string, unknown>;
export type PushScope =
  | { mode: 'all'; startedAt: string }
  | { mode: 'trial'; userId: string; startedAt: string };

function utcInstant(value: unknown): value is string {
  if (
    typeof value !== 'string' ||
    !/^[1-9]\d{3}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(value) ||
    !Number.isFinite(Date.parse(value))
  )
    return false;
  const canonical = new Date(value).toISOString();
  return canonical === value || canonical.replace('.000Z', 'Z') === value;
}

const empty = (value: unknown) => value === undefined || value === '';

/** No implicit audience. In particular, a typo in a trial must never mean everyone. */
export function readPushScope(
  mode: unknown,
  userId: unknown,
  startedAt: unknown,
  deliveryStartedAt?: unknown,
): PushScope | undefined {
  if (mode === 'all' && empty(userId) && empty(startedAt) && utcInstant(deliveryStartedAt))
    return { mode, startedAt: deliveryStartedAt };
  if (
    mode !== 'trial' ||
    !empty(deliveryStartedAt) ||
    typeof userId !== 'string' ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(userId) ||
    !utcInstant(startedAt)
  )
    return undefined;
  return { mode, userId: userId.toLowerCase(), startedAt };
}

/** Only the local MinIO metrics endpoint may receive its private monitoring credential. */
export function isMinioMetricsEndpoint(value: unknown, container = false): value is string {
  const path = '/minio/metrics/v3/cluster/usage/objects';
  if (container && value === 'http://minio:9000' + path) return true;
  if (typeof value !== 'string' || !URL.canParse(value)) return false;
  const url = new URL(value);
  return (
    ['http:', 'https:'].includes(url.protocol) &&
    url.hostname === '127.0.0.1' &&
    Number(url.port) >= 1024 &&
    value === url.origin + path
  );
}

const storage = ['MINIO_ENDPOINT', 'MINIO_ACCESS_KEY', 'MINIO_SECRET_KEY'];
const required: Partial<Record<AppName, string[]>> = {
  'api-gateway': ['TRAVEL_HTTP_URL', 'TRAVEL_GRPC_TARGET', 'GATEWAY_TRAVEL_SECRET'],
  'identity-service': ['IDENTITY_GRPC_PORT', 'IDENTITY_REGISTRATION_MODE'],
  'trip-workspace-service': [
    'TRIP_GRPC_PORT', 'TRAVEL_GRPC_TARGET', 'TRIP_TRAVEL_SECRET', 'TRAVEL_TRIP_SECRET',
    'PLACE_SELECTION_SECRET', 'TRIP_OUTBOX_ENABLED',
  ],
  'travel-intelligence-service': [
    'TRAVEL_GRPC_PORT', 'TRIP_GRPC_TARGET', 'GATEWAY_TRAVEL_SECRET', 'TRIP_TRAVEL_SECRET',
    'TRAVEL_TRIP_SECRET', 'PLACE_SELECTION_SECRET', 'OSRM_URL', 'OPEN_METEO_URL',
    'OPEN_METEO_ARCHIVE_URL', ...storage,
  ],
  'finance-service': ['FINANCE_GRPC_PORT', 'RABBITMQ_URL', 'AUTOMATION_FINANCE_SECRET'],
  'automation-service': ['AUTOMATION_GRPC_PORT', 'FINANCE_GRPC_TARGET', 'AUTOMATION_FINANCE_SECRET'],
};

function invalid(key: string): never {
  throw new Error('Invalid production configuration: ' + key);
}

function credential(value: unknown, minimum = 1) {
  return typeof value === 'string' && value.length >= minimum && value.length <= 4096 &&
    value.trim() === value && !/[\r\n]|change-me|replace-me|placeholder|^<.+>$/i.test(value);
}

function checkSigningKeys(values: Values) {
  if (!/^[\da-f]{64}$/i.test(String(values.IDENTITY_TOKEN_KEY))) invalid('IDENTITY_TOKEN_KEY');
  try {
    const privateKey = createPrivateKey({
      key: Buffer.from(String(values.IDENTITY_ACCESS_PRIVATE_KEY), 'base64'), format: 'der', type: 'pkcs8',
    });
    const publicKey = createPublicKey({
      key: Buffer.from(String(values.IDENTITY_ACCESS_PUBLIC_KEY), 'base64'), format: 'der', type: 'spki',
    });
    if (privateKey.asymmetricKeyType !== 'rsa' ||
        (privateKey.asymmetricKeyDetails?.modulusLength ?? 0) < 2048 ||
        !createPublicKey(privateKey).equals(publicKey)) invalid('IDENTITY_SIGNING_KEY_PAIR');
  } catch {
    invalid('IDENTITY_SIGNING_KEY_PAIR');
  }
}

function checkTravel(values: Values) {
  if (values.TRAVEL_WEATHER_MOCK !== 'false' || values.OSRM_PUBLIC_DEMO !== 'false' ||
      ![undefined, '', 'false'].includes(values.DSS_ROUTE_FIXTURE as string | undefined))
    invalid('TRAVEL_FIXTURES');
  for (const key of ['OPEN_METEO_URL', 'OPEN_METEO_ARCHIVE_URL']) {
    const url = String(values[key]);
    if (!URL.canParse(url) || new URL(url).protocol !== 'https:' ||
        /[?#@\\\s]/.test(url)) invalid(key);
  }
  const enabled = values.DSS_CAPABILITIES_ENABLED === 'true';
  if (enabled && !isAbsolute(String(values.DSS_BOUNDARY_DIR ?? ''))) invalid('DSS_BOUNDARY_DIR');
  const addresses = new Set<string>();
  const graphs = new Set<string>();
  for (const mode of ['DRIVING', 'WALKING', 'CYCLING']) {
    const key = mode === 'DRIVING' ? 'OSRM_URL' : 'OSRM_' + mode + '_URL';
    if (!values[key]) continue;
    const url = String(values[key]);
    if (!/^http:\/\/127\.0\.0\.1:[1-9]\d{3,4}\/?$/.test(url) || !URL.canParse(url) ||
        Number(new URL(url).port) < 1024 || addresses.has(new URL(url).origin)) invalid(key);
    addresses.add(new URL(url).origin);
    if (!enabled) continue;
    const graph = 'OSRM_' + mode + '_GRAPH_REVISION';
    const profile = 'OSRM_' + mode + '_PROFILE_REVISION';
    if (!credential(values[graph]) || graphs.has(String(values[graph]))) invalid(graph);
    if (!credential(values[profile])) invalid(profile);
    graphs.add(String(values[graph]));
  }
}

/** Additional checks for the public single-host deployment, after common loopback validation. */
export function validateProductionSettings(values: Values, app: AppName): void {
  for (const key of required[app] ?? []) if (!credential(values[key])) invalid(key);
  for (const [key, value] of Object.entries(values)) {
    if (key.endsWith('_GRPC_PORT') &&
        (!/^[1-9]\d{3,4}$/.test(String(value)) || Number(value) < 1024 || Number(value) > 65535))
      invalid(key);
  }
  function flag(key: string) {
    if (!['true', 'false'].includes(String(values[key]))) invalid(key);
    return values[key] === 'true';
  }
  switch (app) {
    case 'api-gateway': {
      const hmac = values.BANK_WEBHOOK_SEPAY_SECRET;
      const apiKey = values.BANK_WEBHOOK_SEPAY_API_KEY;
      if ((hmac && apiKey) || (hmac && !credential(hmac, 32)) ||
          (apiKey && !credential(apiKey, 16))) invalid('BANK_WEBHOOK_SEPAY');
      break;
    }
    case 'identity-service':
      if (!['closed', 'allowlist', 'public'].includes(String(values.IDENTITY_REGISTRATION_MODE)) ||
          (values.IDENTITY_REGISTRATION_MODE !== 'allowlist' && values.IDENTITY_REGISTRATION_ALLOWLIST))
        invalid('IDENTITY_REGISTRATION_MODE');
      checkSigningKeys(values);
      break;
    case 'trip-workspace-service':
      if (!flag('TRIP_OUTBOX_ENABLED')) invalid('TRIP_OUTBOX_ENABLED');
      flag('TRIP_MEMBERSHIP_LIFECYCLE_ENABLED');
      break;
    case 'travel-intelligence-service':
      flag('DSS_CAPABILITIES_ENABLED');
      checkTravel(values);
      break;
    case 'finance-service':
      if (values.MOMO_SANDBOX_MODE !== 'disabled' || values.MOMO_CHECKOUT_MODE !== 'disabled' ||
          !['disabled', 'live'].includes(String(values.PAYOS_MODE))) invalid('FINANCE_FEATURE_FLAGS');
      flag('FINANCE_OUTBOX_ENABLED');
      if (values.PAYOS_MODE === 'live') {
        for (const key of ['PAYOS_CLIENT_ID', 'PAYOS_API_KEY', 'PAYOS_CHECKSUM_KEY'])
          if (!credential(values[key], 8) || !/^[\x21-\x7e]{8,200}$/.test(String(values[key]))) invalid(key);
        if (!findVietQrBank(values.PAYOS_BANK_CODE)?.transfer_supported ||
            !/^[a-zA-Z0-9]{1,19}$/.test(String(values.PAYOS_ACCOUNT_NUMBER ?? ''))) invalid('PAYOS_ACCOUNT');
        if (values.PAYOS_RETURN_URL && !isPayosReturnUrl(values.PAYOS_RETURN_URL, true))
          invalid('PAYOS_RETURN_URL');
      }
      break;
    case 'automation-service':
      if (typeof values.SMTP_HOST !== 'string' || values.SMTP_HOST.length > 253 ||
          !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i.test(values.SMTP_HOST) ||
          /\.(?:local|localhost)$/i.test(values.SMTP_HOST))
        invalid('SMTP_HOST');
      if (!credential(values.SMTP_USER)) invalid('SMTP_USER');
      if (!credential(values.SMTP_PASSWORD)) invalid('SMTP_PASSWORD');
      if (values.SMTP_HOST.toLowerCase() === 'smtp.resend.com' &&
          (values.SMTP_USER !== 'resend' || !/^re_[A-Za-z0-9_-]{8,200}$/.test(String(values.SMTP_PASSWORD))))
        invalid('SMTP_RESEND_CREDENTIALS');
      if (!['SEARCHAPI_GOOGLE_FLIGHTS', 'TRAVELPAYOUTS_CACHE'].includes(String(values.PRICE_WATCH_PROVIDER)))
        invalid('PRICE_WATCH_PROVIDER');
      if (flag('PRICE_WATCH_WORKER_ENABLED')) {
        const key = values.PRICE_WATCH_PROVIDER === 'SEARCHAPI_GOOGLE_FLIGHTS'
          ? 'SEARCHAPI_API_KEY' : 'TRAVELPAYOUTS_TOKEN';
        if (!credential(values[key])) invalid(key);
      }
      flag('AUTOMATION_FINANCE_NOTIFICATION_ENABLED');
      flag('AUTOMATION_DRESSCODE_NOTIFICATION_ENABLED');
      flag('REMINDER_WORKER_ENABLED');
      if (flag('PUSH_DELIVERY_ENABLED') && !credential(values.EXPO_PUSH_ACCESS_TOKEN))
        invalid('EXPO_PUSH_ACCESS_TOKEN');
      break;
  }
}
