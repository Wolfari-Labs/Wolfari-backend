// Release checks are deliberately read-only. Never print config, URLs, credentials or driver errors.
import { resolve } from 'node:path';
import { Agent } from 'node:http';
import amqp from 'amqplib';
import { Client as Minio } from 'minio';
import { isEntrypoint } from './cli-entrypoint.mjs';
import { appNames, services, readEnv } from './config.mjs';
import { databaseTargets, doctor } from './migrations.mjs';
import { connectTravel } from './poi/poi-db.mjs';
import { checkMarker, checkTrial, configDirectory, HealthFailure, main, productionProject } from './trial.mjs';

const buckets = {
  'identity-service': ['wolfari-identity-avatars'],
  'finance-service': ['wolfari-finance-receipts'],
  'trip-workspace-service': ['wolfari-trip-covers', 'wolfari-trip-dress-images'],
  'travel-intelligence-service': ['wolfari-poi-images'],
};

export function validateCatalog(rows, dss) {
  if (rows.length !== 1 || rows[0].status !== 'complete' || rows[0].provinces !== 34 ||
      rows[0].golden < 49 || (dss && rows[0].kind !== 'dss-composite-v1'))
    throw new Error('CATALOG_NOT_READY');
}

export async function checkRoute(base) {
  const url = new URL(base);
  if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || !url.port ||
      url.username || url.password || url.pathname !== '/' || url.search || url.hash)
    throw new Error('OSRM_ENDPOINT_INVALID');
  const result = await fetch(new URL('/route/v1/driving/108.22,16.06;108.24,16.05?overview=false', url), {
    signal: AbortSignal.timeout(8000), redirect: 'error',
  });
  const body = await result.json();
  if (!result.ok || body?.code !== 'Ok' || !(body.routes?.[0]?.distance > 0) ||
      !(body.routes[0].duration > 0)) throw new Error('OSRM_NOT_READY');
}

async function checkStorage(configs, infra) {
  const client = (accessKey, secretKey) => {
    const store = new Minio({ endPoint: '127.0.0.1', port: Number(infra.MINIO_API_PORT),
      useSSL: false, accessKey, secretKey, transportAgent: new Agent({ timeout: 5000 }) });
    store.setRequestOptions({ timeout: 5000 });
    return store;
  };
  const admin = client(infra.MINIO_ROOT_USER, infra.MINIO_ROOT_PASSWORD);
  for (const [name, names] of Object.entries(buckets)) {
    const config = configs.get(name);
    const scoped = client(config.MINIO_ACCESS_KEY, config.MINIO_SECRET_KEY);
    for (const bucket of names) {
      if (!(await scoped.bucketExists(bucket))) throw new Error('MISSING_BUCKET');
      try {
        if (await admin.getBucketPolicy(bucket)) throw new Error('UNEXPECTED_BUCKET_POLICY');
      } catch (error) {
        if (error.code !== 'NoSuchBucketPolicy') throw error;
      }
    }
  }
}

async function run() {
  let stage = 'configuration';
  try {
    const directory = configDirectory();
    const marker = await checkMarker(directory);
    if (marker.project !== productionProject || marker.origin !== 'https://wolfari.thepiece.io.vn')
      throw new Error('WRONG_TARGET');
    const configs = await checkTrial(directory);
    const infra = await readEnv(resolve(directory, '.env'));
    stage = 'migration history';
    for (const target of await databaseTargets(services, (name) => configs.get(appNames[name]).DATABASE_URL)) {
      if ((await doctor(target)).status !== 'OK') throw new Error('SCHEMA');
    }
    console.log('PASS migration checksums and schema for five databases');
    stage = 'national POI snapshot';
    const travel = configs.get('travel-intelligence-service');
    const db = await connectTravel(travel.DATABASE_URL, { statementTimeout: '90s' });
    try {
      const { rows } = await db.query(`SELECT s.manifest->>'kind' AS kind,
        s.manifest->>'status' AS status, count(distinct p.province_code)::int AS provinces,
        count(*) FILTER (WHERE p.tier IN (1,2,3))::int AS golden
        FROM poi_snapshots s JOIN pois p ON p.snapshot_id=s.id WHERE s.is_active GROUP BY s.id`);
      validateCatalog(rows, travel.DSS_CAPABILITIES_ENABLED === 'true');
    } finally { await db.end(); }
    stage = 'OSRM driving';
    await checkRoute(travel.OSRM_URL);
    console.log('PASS active national catalog and driving route');
    stage = 'broker login';
    const broker = await amqp.connect(configs.get('trip-workspace-service').RABBITMQ_URL, { timeout: 5000 });
    broker.on('error', () => {});
    await broker.close();
    stage = 'scoped bucket access and privacy';
    await checkStorage(configs, infra);
    console.log('PASS RabbitMQ login and private storage');
    stage = 'application health';
    await main(['health']);
    console.log('PASS local VPS release checks. Verify public HTTPS and enabled providers separately.');
  } catch (error) {
    const detail = error instanceof HealthFailure ? ' ' + error.message : '';
    console.error('FAIL production readiness at ' + stage + detail);
    process.exitCode = 1;
  }
}
if (isEntrypoint(import.meta)) await run();
