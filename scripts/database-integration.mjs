import assert from 'node:assert/strict';
import { fork, spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdtemp, readFile, writeFile, mkdir, rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { randomBytes, generateKeyPairSync } from 'node:crypto';
import { parseEnv } from 'node:util';
import pg from 'pg';
import { root, services, apps, appEnvironment, databaseUrl } from './config.mjs';
import { compose } from './infrastructure.mjs';
import { startTestService } from './test-container.mjs';
import { createTestPortAllocator } from './test-ports.mjs';
import { migrate, migrationFiles, connectDatabase, history, safeError } from './migrations.mjs';
import { checkFundRepository } from '../apps/finance-service/tests/database/fund-repository.integration.mjs';
import { checkLedgerRepository } from '../apps/finance-service/tests/database/ledger-repository.integration.mjs';
import { checkContributionRepository } from '../apps/finance-service/tests/database/contribution-repository.integration.mjs';
import { checkPaymentDestinationRepository } from '../apps/finance-service/tests/database/payment-destination-repository.integration.mjs';
import { checkPriceWatchRepository } from '../apps/automation-service/tests/database/price-watch-repository.integration.mjs';
import { checkPriceWatchWorkerRepository } from '../apps/automation-service/tests/database/price-watch-worker-repository.integration.mjs';
import { checkPriceAlertRepository } from '../apps/automation-service/tests/database/price-alert-repository.integration.mjs';
import { checkNotificationRepository } from '../apps/automation-service/tests/database/notification-repository.integration.mjs';
import { checkPriceWatchConcurrency } from './price-watch-concurrency.integration.mjs';
import {
  checkPlacesCache,
  checkPoiCatalog,
  checkCachedPriceAlerts,
} from './provider-cache-integration.mjs';
import { checkOvertureSnapshots } from './poi-overture-integration.mjs';

const require = createRequire(import.meta.url);
const { DatabaseProvider, databaseConfig } = require('../packages/database/dist/index.js');
const project = `wolfari-test-${randomBytes(6).toString('hex')}`;
const children = [];
let checks = 0;
let provider;
let created = false;
let directory;
let env;
let stage = 'setup';
const pass = (message) => {
  checks++;
  console.log(`PASS ${message}`);
};
const port = createTestPortAllocator();
async function db(service, work) {
  const client = await connectDatabase(service, databaseUrl(env, service));
  try {
    return await work(client);
  } finally {
    await client.end();
  }
}
async function waitForDatabase(service, timeoutMs = 180000) {
  const deadline = Date.now() + timeoutMs;
  while (true) {
    try {
      await db(service, (client) => client.query('SELECT 1'));
      return;
    } catch (error) {
      if (['28P01', '42501'].includes(error.code) || error.message === 'WRONG_DATABASE_OR_ROLE')
        throw error;
      if (Date.now() >= deadline) throw new Error('POSTGRES_RESTART_TIMEOUT');
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  }
}
function docker(args) {
  return compose(env, args, { project, envFile: resolve(directory, '.env') });
}
function dockerDiagnostic(args) {
  return new Promise((resolveResult) => {
    const command = [
      'compose',
      '--project-name',
      project,
      '--env-file',
      resolve(directory, '.env'),
      '-f',
      resolve(root, 'infrastructure/docker-compose.yml'),
      ...args,
    ];
    const child = spawn('docker', command, {
      env: { ...process.env, ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let output = '';
    const append = (chunk) => {
      output = (output + chunk.toString()).slice(-16000);
    };
    child.stdout.on('data', append);
    child.stderr.on('data', append);
    const timer = setTimeout(() => child.kill(), 10000);
    child.once('error', (error) => {
      clearTimeout(timer);
      resolveResult({ code: error.code ?? 'ERROR', output });
    });
    child.once('close', (code) => {
      clearTimeout(timer);
      resolveResult({ code, output });
    });
  });
}
async function reportDockerDiagnostics() {
  if (!created || !directory || !env) return;
  for (const [label, args] of [
    ['containers', ['ps', '--all']],
    ['postgres logs', ['logs', '--no-color', '--tail=80', 'postgres']],
  ]) {
    const result = await dockerDiagnostic(args);
    let output = result.output;
    for (const [key, value] of Object.entries(env)) {
      if (/(?:PASS|PASSWORD|SECRET|TOKEN|PRIVATE_KEY)/.test(key) && value)
        output = output.replaceAll(String(value), '[REDACTED]');
    }
    console.error(`db:test Docker ${label} (exit ${result.code}):\n${output || '(no output)'}`);
  }
}
function bootstrapFailureProbe() {
  return new Promise((resolvePromise, reject) => {
    const args = [
      'compose',
      '--project-name',
      project,
      '--env-file',
      resolve(directory, '.env'),
      '-f',
      resolve(root, 'infrastructure/docker-compose.yml'),
      'exec',
      '-T',
      'postgres',
      'psql',
      '--set=ON_ERROR_STOP=1',
      '--username',
      env.POSTGRES_USER,
      '--dbname',
      'postgres',
    ];
    const child = spawn('docker', args, {
      env: { ...process.env, ...env },
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    child.once('error', reject);
    child.once('exit', (code) => resolvePromise({ code, stdout, stderr }));
    child.stdin.end('SELECT 1/0;\nSELECT 42 AS should_not_run;\n');
  });
}
async function health(app, endpoint, status = 200) {
  const started = Date.now();
  const response = await fetch(`http://127.0.0.1:${app.testPort}/health/${endpoint}`, {
    signal: AbortSignal.timeout(3500),
    headers: { 'x-correlation-id': 'ab814514-965c-443b-ae80-257a6776d89d' },
  });
  assert.equal(response.status, status);
  const body = await response.json();
  assert.equal(body.service, app.name);
  if (endpoint === 'ready') {
    assert.equal(body.correlation_id, 'ab814514-965c-443b-ae80-257a6776d89d');
    assert(Date.now() - started < 3000);
  }
  return body;
}
function reportAppDiagnostics() {
  for (const child of children.filter(
    (item) => !item.live || item.exitCode !== null || item.signalCode !== null,
  )) {
    let output = child.output;
    for (const [key, value] of Object.entries(child.testEnvironment)) {
      if (/(?:PASSWORD|PASS|SECRET|TOKEN|KEY|DATABASE_URL)/.test(key) && value)
        output = output.replaceAll(String(value), '[REDACTED]');
    }
    output = output.replace(/([a-z][a-z0-9+.-]*:\/\/)[^\s/@]+:[^\s/@]+@/gi, '$1[REDACTED]@');
    console.error(
      `db:test app ${child.appName} (exit ${child.exitCode ?? 'running'}, signal ${child.signalCode ?? 'none'}):\n${output.slice(-8000) || '(no output)'}`,
    );
  }
}
async function launchApps() {
  for (const app of apps) app.testPort = await port();
  const grpcPort = await port();
  const tripGrpcPort = await port();
  const automationGrpcPort = await port();
  const financeGrpcPort = await port();
  const bindings = {
    ...Object.fromEntries(
      [
        'POSTGRES_PORT',
        'RABBITMQ_PORT',
        'RABBITMQ_MANAGEMENT_PORT',
        'MINIO_API_PORT',
        'MINIO_CONSOLE_PORT',
      ].map((key) => [key, Number(env[key])]),
    ),
    ...Object.fromEntries(apps.map((app) => [app.portKey, app.testPort])),
    IDENTITY_GRPC_PORT: grpcPort,
    TRIP_GRPC_PORT: tripGrpcPort,
    AUTOMATION_GRPC_PORT: automationGrpcPort,
    FINANCE_GRPC_PORT: financeGrpcPort,
  };
  assert.equal(
    new Set(Object.values(bindings)).size,
    Object.keys(bindings).length,
    'TEST_PORT_ASSIGNMENT_COLLISION',
  );
  console.log(`db:test port assignments: ${JSON.stringify(bindings)}`);
  const pair = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const secrets = Object.fromEntries(
    ['GATEWAY', 'AUTOMATION', 'TRIP', 'FINANCE', 'TRAVEL', 'EXPORT'].map((caller) => [
      `${caller}_IDENTITY_SECRET`,
      randomBytes(32).toString('hex'),
    ]),
  );
  const gatewayTripSecret = randomBytes(32).toString('hex');
  const financeTripSecret = randomBytes(32).toString('hex');
  const travelTripSecret = randomBytes(32).toString('hex');
  const automationTripSecret = randomBytes(32).toString('hex');
  const gatewayAutomationSecret = randomBytes(32).toString('hex');
  const gatewayFinanceSecret = randomBytes(32).toString('hex');
  const tripFinanceSecret = randomBytes(32).toString('hex');
  const gatewayPort = apps.find((app) => app.name === 'api-gateway').testPort;
  const identityPort = apps.find((app) => app.name === 'identity-service').testPort;
  const tripPort = apps.find((app) => app.name === 'trip-workspace-service').testPort;
  for (const app of apps) {
    const values = {
      NODE_ENV: 'test',
      [app.portKey]: String(app.testPort),
      ...(app.service ? { DATABASE_URL: databaseUrl(env, app.service) } : {}),
      ...(app.name === 'identity-service'
        ? {
            ...secrets,
            IDENTITY_GRPC_PORT: String(grpcPort),
            IDENTITY_ACCESS_PRIVATE_KEY: pair.privateKey
              .export({ type: 'pkcs8', format: 'der' })
              .toString('base64'),
            IDENTITY_ACCESS_PUBLIC_KEY: pair.publicKey
              .export({ type: 'spki', format: 'der' })
              .toString('base64'),
            IDENTITY_TOKEN_KEY: randomBytes(32).toString('hex'),
            RABBITMQ_URL: 'amqp://127.0.0.1:9',
            MINIO_ENDPOINT: '127.0.0.1:9',
            MINIO_ACCESS_KEY: 'test',
            MINIO_SECRET_KEY: 'test',
            IDENTITY_LINK_BASE_URL: `http://127.0.0.1:${gatewayPort}`,
          }
        : {}),
      ...(app.name === 'finance-service'
        ? {
            FINANCE_GRPC_PORT: String(financeGrpcPort),
            GATEWAY_FINANCE_SECRET: gatewayFinanceSecret,
            FINANCE_TRIP_SECRET: financeTripSecret,
            TRIP_FINANCE_SECRET: tripFinanceSecret,
            TRIP_GRPC_TARGET: `127.0.0.1:${tripGrpcPort}`,
            MOMO_SANDBOX_MODE: 'disabled',
          }
        : {}),
      ...(app.name === 'travel-intelligence-service'
        ? {
            TRIP_GRPC_TARGET: `127.0.0.1:${tripGrpcPort}`,
            TRAVEL_TRIP_SECRET: travelTripSecret,
          }
        : {}),
      ...(app.name === 'automation-service'
        ? {
            AUTOMATION_GRPC_PORT: String(automationGrpcPort),
            GATEWAY_AUTOMATION_SECRET: gatewayAutomationSecret,
            AUTOMATION_CURSOR_SECRET: randomBytes(32).toString('hex'),
            TRIP_GRPC_TARGET: `127.0.0.1:${tripGrpcPort}`,
            AUTOMATION_TRIP_SECRET: automationTripSecret,
            AUTOMATION_IDENTITY_SECRET: secrets.AUTOMATION_IDENTITY_SECRET,
            IDENTITY_GRPC_TARGET: `127.0.0.1:${grpcPort}`,
            RABBITMQ_URL: 'amqp://127.0.0.1:9',
            SMTP_HOST: '127.0.0.1',
            SMTP_PORT: '9',
          }
        : {}),
      ...(app.name === 'trip-workspace-service'
        ? {
            TRIP_INVITATION_TOKEN_KEY: randomBytes(32).toString('hex'),
            TRIP_INVITATION_LINK_BASE_URL: `http://127.0.0.1:${gatewayPort}`,
            IDENTITY_GRPC_TARGET: `127.0.0.1:${grpcPort}`,
            TRIP_IDENTITY_SECRET: secrets.TRIP_IDENTITY_SECRET,
            TRIP_OUTBOX_ENABLED: 'false',
            TRIP_MEMBERSHIP_LIFECYCLE_ENABLED: 'false',
            FINANCE_GRPC_TARGET: `127.0.0.1:${financeGrpcPort}`,
            TRIP_FINANCE_SECRET: tripFinanceSecret,
            TRIP_GRPC_PORT: String(tripGrpcPort),
            GATEWAY_TRIP_SECRET: gatewayTripSecret,
            FINANCE_TRIP_SECRET: financeTripSecret,
            TRAVEL_TRIP_SECRET: travelTripSecret,
            AUTOMATION_TRIP_SECRET: automationTripSecret,
          }
        : {}),
      ...(app.name === 'api-gateway'
        ? {
            GATEWAY_IDENTITY_SECRET: secrets.GATEWAY_IDENTITY_SECRET,
            GATEWAY_TRIP_SECRET: gatewayTripSecret,
            FINANCE_GRPC_TARGET: `127.0.0.1:${financeGrpcPort}`,
            GATEWAY_FINANCE_SECRET: gatewayFinanceSecret,
            GATEWAY_CSRF_KEY: randomBytes(32).toString('hex'),
            IDENTITY_HTTP_URL: `http://127.0.0.1:${identityPort}`,
            IDENTITY_GRPC_TARGET: `127.0.0.1:${grpcPort}`,
            TRIP_HTTP_URL: `http://127.0.0.1:${tripPort}`,
            TRIP_GRPC_TARGET: `127.0.0.1:${tripGrpcPort}`,
            AUTOMATION_GRPC_TARGET: `127.0.0.1:${automationGrpcPort}`,
            GATEWAY_AUTOMATION_SECRET: gatewayAutomationSecret,
            WEB_ORIGIN: `http://127.0.0.1:${gatewayPort}`,
          }
        : {}),
    };
    const testEnvironment = appEnvironment(app, values);
    const child = fork(resolve(root, 'apps', app.name, 'dist/main.js'), [], {
      env: testEnvironment,
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
      windowsHide: true,
    });
    child.appName = app.name;
    child.testEnvironment = testEnvironment;
    child.output = '';
    child.live = false;
    const append = (chunk) => {
      child.output += chunk.toString();
      if (child.output.length > 64000) {
        child.output = child.output.slice(-64000);
        child.output = child.output.slice(child.output.indexOf('\n') + 1);
      }
    };
    child.stdout.on('data', append);
    child.stderr.on('data', append);
    child.once('error', () => {
      child.startFailed = true;
    });
    children.push(child);
  }
  const deadline = Date.now() + 20000;
  for (const app of apps) {
    const child = children.find((item) => item.appName === app.name);
    while (true) {
      if (child.startFailed || child.exitCode !== null || child.signalCode !== null)
        throw new Error('APP_START_FAILED');
      try {
        await health(app, 'live');
        child.live = true;
        break;
      } catch (error) {
        if (Date.now() > deadline) throw new Error('APP_START_TIMEOUT', { cause: error });
        await new Promise((resolve) => setTimeout(resolve, 200));
      }
    }
  }
}
async function main() {
  await mkdir(resolve(root, '.cache'), { recursive: true });
  directory = await mkdtemp(resolve(root, '.cache', 'db-test-'));
  env = parseEnv(
    (await readFile(resolve(root, '.env.example'), 'utf8')).replace(/change-me-[\w-]+/g, () =>
      randomBytes(24).toString('hex'),
    ),
  );
  for (const key of [
    'POSTGRES_PORT',
    'RABBITMQ_PORT',
    'RABBITMQ_MANAGEMENT_PORT',
    'MINIO_API_PORT',
    'MINIO_CONSOLE_PORT',
  ])
    env[key] = String(await port());
  await writeFile(
    resolve(directory, '.env'),
    Object.entries(env)
      .map(([key, value]) => `${key}=${value}`)
      .join('\n'),
    { mode: 0o600 },
  );
  created = true;
  stage = 'postgres-start';
  await docker(['up', '-d', '--wait', '--wait-timeout', '180', 'postgres']);
  stage = 'bootstrap-error-stop';
  const bootstrapProbe = await bootstrapFailureProbe();
  assert.notEqual(bootstrapProbe.code, 0);
  assert(!bootstrapProbe.stdout.includes('should_not_run'));
  assert.match(bootstrapProbe.stderr, /division by zero/i);
  pass('psql bootstrap dừng ngay và trả mã lỗi khi SQL thất bại');
  stage = 'migrations';
  const files = Object.fromEntries(
    await Promise.all(services.map(async (service) => [service, await migrationFiles(service)])),
  );
  await Promise.all([
    migrate('identity', databaseUrl(env, 'identity'), files.identity),
    migrate('identity', databaseUrl(env, 'identity'), files.identity),
  ]);
  pass('hai runner đồng thời chỉ áp dụng V001 một lần');
  await migrate('trip', databaseUrl(env, 'trip'), files.trip.slice(0, 1));
  const fixtureTrip = '90000000-0000-4000-8000-000000000001';
  const fixtureActor = '90000000-0000-4000-8000-000000000002';
  await db('trip', async (client) => {
    await client.query(
      "INSERT INTO trips(id,name,start_at,end_at,timezone,created_by_user_id) VALUES($1,'Upgrade fixture',now(),now()+interval '1 day','Asia/Ho_Chi_Minh',$2)",
      [fixtureTrip, fixtureActor],
    );
    await client.query(
      "INSERT INTO invitations(trip_id,email,invited_by_user_id,token_hash,expires_at,invitation_type,status) VALUES($1,'upgrade@example.test',$2,'upgrade-accepted',now()+interval '1 day','EMAIL','ACCEPTED')",
      [fixtureTrip, fixtureActor],
    );
  });
  await assert.rejects(
    migrate('trip', databaseUrl(env, 'trip'), files.trip),
    (error) => error.message === 'INVITATION_ACCEPTANCE_BACKFILL_REQUIRED',
  );
  await db('trip', async (client) => {
    assert.deepEqual(await history(client, files.trip), ['V001']);
    await client.query("UPDATE invitations SET status='PENDING' WHERE trip_id=$1", [fixtureTrip]);
    await client.query(
      "INSERT INTO invitations(trip_id,email,invited_by_user_id,token_hash,expires_at,invitation_type) VALUES($1,' UPGRADE@EXAMPLE.TEST ',$2,'upgrade-duplicate',now()+interval '1 day','EMAIL')",
      [fixtureTrip, fixtureActor],
    );
  });
  await assert.rejects(
    migrate('trip', databaseUrl(env, 'trip'), files.trip),
    (error) => error.message === 'DUPLICATE_PENDING_INVITATIONS',
  );
  await db('trip', async (client) => {
    await client.query("DELETE FROM invitations WHERE token_hash='upgrade-duplicate'");
  });
  await migrate('trip', databaseUrl(env, 'trip'), files.trip.slice(0, 2));
  await db('trip', async (client) => {
    await client.query(
      "INSERT INTO activities(trip_id,title,activity_type,position,source,created_by_user_id) VALUES($1,'Legacy dayless','OTHER',0,'MANUAL',$2)",
      [fixtureTrip, fixtureActor],
    );
  });
  await migrate('trip', databaseUrl(env, 'trip'), files.trip);
  await db('trip', async (client) => {
    assert.equal(
      (await client.query('SELECT scheduled_date FROM activities WHERE trip_id=$1', [fixtureTrip]))
        .rows[0].scheduled_date,
      null,
    );
    await client.query('DELETE FROM activities WHERE trip_id=$1', [fixtureTrip]);
    assert.equal(
      (await client.query("SELECT * FROM invitations WHERE token_hash='upgrade-accepted'")).rows[0]
        .status,
      'PENDING',
    );
    await client.query('DELETE FROM invitations WHERE trip_id=$1', [fixtureTrip]);
    await client.query('DELETE FROM trips WHERE id=$1', [fixtureTrip]);
  });
  pass(
    'V001 upgrade preserves data; ambiguous acceptance and duplicate pending fail without partial migration',
  );
  await migrate('automation', databaseUrl(env, 'automation'), files.automation.slice(0, 1));
  await db('automation', async (client) => {
    const group = (
      await client.query(
        `INSERT INTO price_query_groups(provider,transport_type,canonical_key,origin,destination,departure_date,passenger_count,currency,params) VALUES('MOCK_FLIGHT','FLIGHT','upgrade-fixture','DAD','SGN','2026-11-01',1,'VND','{}') RETURNING id`,
      )
    ).rows[0];
    await client.query(
      `INSERT INTO price_watches(query_group_id,user_id,trip_id,threshold_price,currency,expires_at,client_request_id,request_hash) VALUES($1,'90000000-0000-4000-8000-000000000011','90000000-0000-4000-8000-000000000012',1000000,'VND',now()+interval '1 day','90000000-0000-4000-8000-000000000013','fixture')`,
      [group.id],
    );
  });
  await assert.rejects(
    migrate('automation', databaseUrl(env, 'automation'), files.automation),
    (error) => error.message === 'PRICE_WATCH_MEMBERSHIP_BACKFILL_REQUIRED',
  );
  await db('automation', async (client) => {
    assert.deepEqual(await history(client, files.automation), ['V001']);
    await client.query('DELETE FROM price_watches');
    await client.query('DELETE FROM price_query_groups');
  });
  pass('Automation V002 refuses to guess membership ownership for existing watches');
  for (const service of services) {
    await migrate(service, databaseUrl(env, service), files[service]);
    await migrate(service, databaseUrl(env, service), files[service]);
  }
  pass('cài mới và chạy lại cả 5 migration');
  stage = 'schema-and-constraints';
  const counts = [8, 37, 21, 20, 16];
  let fks = 0;
  for (const [index, service] of services.entries())
    await db(service, async (client) => {
      assert.equal(
        (await client.query("SELECT count(*)::int AS n FROM pg_tables WHERE schemaname='public'"))
          .rows[0].n,
        counts[index],
      );
      fks += (
        await client.query(
          "SELECT count(*)::int AS n FROM pg_constraint WHERE contype='f' AND connamespace='public'::regnamespace",
        )
      ).rows[0].n;
      assert.deepEqual(
        await history(client, files[service]),
        service === 'automation'
          ? ['V001', 'V002', 'V003', 'V004', 'V005', 'V006', 'V007', 'V008', 'V009', 'V010']
          : service === 'trip'
            ? [
                'V001',
                'V002',
                'V003',
                'V004',
                'V005',
                'V006',
                'V007',
                'V008',
                'V009',
                'V010',
                'V011',
                'V012',
                'V013',
                'V014',
                'V015',
                'V016',
              ]
            : service === 'finance'
              ? ['V001', 'V002', 'V003', 'V004', 'V005', 'V006', 'V007', 'V008']
              : service === 'identity'
                ? ['V001', 'V002']
                : service === 'travel'
                  ? ['V001', 'V002', 'V003', 'V004', 'V005', 'V006', 'V007', 'V008', 'V009']
                  : ['V001'],
      );
    });
  assert.equal(fks, 101);
  pass('97 bảng mô hình + 5 lịch sử, 101 FK');
  await db('finance', async (client) => {
    await client.query(
      await readFile(
        resolve(root, 'apps/finance-service/tests/database/V004_constraints.sql'),
        'utf8',
      ),
    );
  });
  pass('Finance V004 verifier assignment and confirmation constraints');
  await db('finance', async (client) => {
    await client.query(
      await readFile(
        resolve(root, 'apps/finance-service/tests/database/V005_constraints.sql'),
        'utf8',
      ),
    );
  });
  pass('Finance V005 handover active uniqueness, snapshots and two-party confirmation constraints');
  await db('finance', async (client) => {
    await client.query(
      await readFile(
        resolve(root, 'apps/finance-service/tests/database/V006_constraints.sql'),
        'utf8',
      ),
    );
  });
  pass('Finance V006 bank transfer receipt uniqueness, status and contribution constraints');
  await db('finance', async (client) => {
    await client.query(
      await readFile(
        resolve(root, 'apps/finance-service/tests/database/V007_constraints.sql'),
        'utf8',
      ),
    );
  });
  pass('Finance V007 bank transfer resolution is complete, known and only on RESOLVED rows');
  await db('finance', async (client) => {
    await client.query(
      await readFile(
        resolve(root, 'apps/finance-service/tests/database/V008_constraints.sql'),
        'utf8',
      ),
    );
  });
  pass('Finance V008 accepts payOS LIVE payment attempts beside MoMo Sandbox');
  await db('trip', async (client) => {
    await client.query(
      await readFile(
        resolve(root, 'apps/trip-workspace-service/tests/database/V002_constraints.sql'),
        'utf8',
      ),
    );
  });
  pass('V002 normalized pending email and same-Trip acceptance constraints');
  await db('trip', async (client) => {
    await client.query(
      await readFile(
        resolve(root, 'apps/trip-workspace-service/tests/database/V003_constraints.sql'),
        'utf8',
      ),
    );
  });
  pass('V003 date/timestamp exclusivity, calendar bounds and failed-update rollback');
  await db('trip', async (client) => {
    await client.query(
      await readFile(
        resolve(root, 'apps/trip-workspace-service/tests/database/V007_constraints.sql'),
        'utf8',
      ),
    );
  });
  pass('V007 group-link use limits and one admission per membership');
  await db('automation', checkPriceWatchRepository);
  pass(
    'Automation PriceWatchRepository: idempotency, shared query, version, transition and observations',
  );
  await db('automation', (client) =>
    checkPriceWatchWorkerRepository(client, databaseUrl(env, 'automation')),
  );
  pass('Automation PriceWatchWorkerRepository: slot, lease, retry, terminal result and expiry');
  stage = 'price-watch-concurrency';
  await checkPriceWatchConcurrency(databaseUrl(env, 'automation'));
  pass(
    'Automation Price Watch: real deadlock recovery, one provider fetch and dispatch eligibility',
  );
  stage = 'price-alert-repository';
  await db('automation', checkPriceAlertRepository);
  await db('travel', checkPlacesCache);
  await db('travel', checkPoiCatalog);
  await db('automation', checkCachedPriceAlerts);
  pass(
    'provider adapters: real cache DB TTL/stale + cached VND stale suppression, fresh alert and observation dedup (HTTP mock only)',
  );
  stage = 'poi-overture-snapshots';
  await db('travel', (client) => checkOvertureSnapshots(client, databaseUrl(env, 'travel')));
  pass(
    'POI Overture: nạp snapshot inactive (golden giữ nguyên), poi:snapshots, poi:activate hai chiều, chặn snapshot đang nạp',
  );
  pass('Automation PriceAlertRepository: rule, cooldown, lease, notification and lifecycle');
  await db('automation', checkNotificationRepository);
  pass('Automation NotificationRepository: preference, device isolation, inbox and read state');
  for (const service of ['identity', 'trip', 'finance'])
    await db(service, async (client) => {
      await client.query(
        await readFile(
          resolve(
            root,
            'apps',
            apps.find((a) => a.service === service).name,
            'tests/database/V001_constraints.sql',
          ),
          'utf8',
        ),
      );
      if (service === 'trip')
        await client.query(
          await readFile(
            resolve(root, 'apps/trip-workspace-service/tests/database/V001_plan_constraints.sql'),
            'utf8',
          ),
        );
    });
  pass('3 fixture constraint hiện có (ROLLBACK)');
  stage = 'finance-fund-repository';
  await db('finance', checkFundRepository);
  pass('Finance FundRepository: đúng Trip, bigint/null/date chính xác, fixture rollback');
  stage = 'finance-ledger-repository';
  await db('finance', checkLedgerRepository);
  pass('Finance LedgerRepository: phân trang sequence, cách ly Fund, bigint và rollback');
  stage = 'finance-contribution-repository';
  await db('finance', checkContributionRepository);
  pass('Finance ContributionRepository: đúng Fund/Request, bigint, lịch sử và rollback');
  stage = 'finance-payment-destination-repository';
  await db('finance', checkPaymentDestinationRepository);
  pass('Finance PaymentDestinationRepository: đúng Fund/IDs, cấu hình và rollback');
  stage = 'database-isolation';
  for (const source of services)
    for (const target of services.filter((s) => s !== source)) {
      const url = new URL(databaseUrl(env, source));
      url.pathname = `/${target}_db`;
      const client = new pg.Client({ connectionString: url.href, connectionTimeoutMillis: 2000 });
      try {
        await assert.rejects(client.connect(), (error) => error.code === '42501');
      } finally {
        await client.end().catch(() => {});
      }
    }
  pass('20/20 kết nối chéo database bị PostgreSQL từ chối');
  await assert.rejects(
    connectDatabase('identity', databaseUrl(env, 'travel')),
    /WRONG_DATABASE_OR_ROLE/,
  );
  const wrongPassword = new URL(databaseUrl(env, 'identity'));
  wrongPassword.password = 'wrong-password';
  await assert.rejects(
    connectDatabase('identity', wrongPassword.href),
    (error) => error.code === '28P01',
  );
  pass('sai database/role và mật khẩu đều bị chặn');
  stage = 'migration-failure-cases';
  await db('travel', async (client) => {
    await client.query('SELECT pg_advisory_lock(1464814674, 1)');
    try {
      await assert.rejects(
        migrate('travel', databaseUrl(env, 'travel'), files.travel, 200),
        /MIGRATION_LOCK_TIMEOUT/,
      );
    } finally {
      await client.query('SELECT pg_advisory_unlock(1464814674, 1)');
    }
  });
  pass('runner timeout khi khóa đang bận');
  // The probe takes the next free travel version, so new real migrations never collide with it.
  const probeVersion = `V${String(files.travel.length + 1).padStart(3, '0')}`;
  await assert.rejects(
    migrate('travel', databaseUrl(env, 'travel'), [
      ...files.travel,
      {
        version: probeVersion,
        sql: `BEGIN; CREATE TABLE rollback_probe(id int); SELECT 1/0; INSERT INTO schema_migrations(version) VALUES('${probeVersion}'); COMMIT;`,
      },
    ]),
    (error) => error.code === '22012',
  );
  await db('travel', async (client) => {
    assert.equal(
      (await client.query("SELECT to_regclass('public.rollback_probe') AS name")).rows[0].name,
      null,
    );
    assert.deepEqual(await history(client, files.travel), [
      'V001',
      'V002',
      'V003',
      'V004',
      'V005',
      'V006',
      'V007',
      'V008',
      'V009',
    ]);
    await client.query("INSERT INTO schema_migrations(version) VALUES('V999')");
    try {
      await assert.rejects(history(client, files.travel), /UNKNOWN_OR_INVALID/);
    } finally {
      await client.query("DELETE FROM schema_migrations WHERE version='V999'");
    }
    await client.query('ALTER TABLE schema_migrations RENAME TO saved_migrations');
    try {
      await assert.rejects(
        migrate('travel', databaseUrl(env, 'travel'), files.travel),
        /UNVERSIONED_SCHEMA/,
      );
    } finally {
      await client.query('ALTER TABLE saved_migrations RENAME TO schema_migrations');
    }
  });
  pass('rollback migration lỗi; từ chối lịch sử lạ và schema chưa đánh phiên bản');

  stage = 'database-provider';
  const config = databaseConfig({ DATABASE_URL: databaseUrl(env, 'travel') }, 'travel');
  provider = new DatabaseProvider(new pg.Pool(config), config, 'travel');
  await provider.query('CREATE TABLE provider_probe(value bigint, precise numeric)');
  await provider.withTransaction((client) =>
    client.query('INSERT INTO provider_probe VALUES($1,$2)', ['9007199254740993', '12.34']),
  );
  await assert.rejects(
    provider.withTransaction(async (client) => {
      await client.query('INSERT INTO provider_probe VALUES(2,3)');
      throw new Error('rollback');
    }),
  );
  assert.deepEqual((await provider.query('SELECT * FROM provider_probe')).rows, [
    { value: '9007199254740993', precise: '12.34' },
  ]);
  assert.equal(provider.pool.totalCount, provider.pool.idleCount);
  pass('provider commit/rollback, bigint/numeric chính xác, trả connection về pool');
  stage = 'app-startup-readiness';
  await launchApps();
  for (const app of apps.filter((a) => a.service)) await health(app, 'ready');
  pass('7 liveness, 5 readiness trên cổng thử nghiệm');
  stage = 'missing-migration-readiness';
  for (const service of ['trip', 'finance']) {
    const app = apps.find((a) => a.service === service);
    await db(service, async (client) => {
      await client.query("DELETE FROM schema_migrations WHERE version='V002'");
      try {
        assert.equal((await health(app, 'ready', 503)).checks.migrations, 'missing');
      } finally {
        await client.query("INSERT INTO schema_migrations(version) VALUES('V002')");
      }
    });
    await health(app, 'ready');
  }
  pass('Trip and Finance require V002, not merely V001, for readiness');
  await db('trip', async (client) => {
    await client.query("DELETE FROM schema_migrations WHERE version='V003'");
    try {
      assert.equal(
        (
          await health(
            apps.find((a) => a.service === 'trip'),
            'ready',
            503,
          )
        ).checks.migrations,
        'missing',
      );
    } finally {
      await client.query("INSERT INTO schema_migrations(version) VALUES('V003')");
    }
  });
  await health(
    apps.find((a) => a.service === 'trip'),
    'ready',
  );
  pass('Trip day-only scheduling requires V003; legacy rows retain NULL dates');
  const financeApp = apps.find((a) => a.service === 'finance');
  await db('finance', async (client) => {
    await client.query("DELETE FROM schema_migrations WHERE version='V003'");
    try {
      assert.equal((await health(financeApp, 'ready', 503)).checks.migrations, 'missing');
    } finally {
      await client.query("INSERT INTO schema_migrations(version) VALUES('V003')");
    }
    const { rows } = await client.query(
      "SELECT indexdef FROM pg_indexes WHERE schemaname='public' AND indexname='finance_audit_history_idx'",
    );
    assert.match(rows[0].indexdef, /fund_id, occurred_at DESC, id DESC/);
  });
  await health(financeApp, 'ready');
  pass('Finance requires V003 and has the audit history keyset index');
  const automationApp = apps.find((a) => a.service === 'automation');
  await db('automation', async (client) => {
    await client.query("DELETE FROM schema_migrations WHERE version='V005'");
    try {
      assert.equal((await health(automationApp, 'ready', 503)).checks.migrations, 'missing');
    } finally {
      await client.query("INSERT INTO schema_migrations(version) VALUES('V005')");
    }
  });
  await health(automationApp, 'ready');
  pass('Automation requires V005 for readiness');
  await db('automation', async (client) => {
    await client.query("DELETE FROM schema_migrations WHERE version='V006'");
    try {
      assert.equal((await health(automationApp, 'ready', 503)).checks.migrations, 'missing');
    } finally {
      await client.query("INSERT INTO schema_migrations(version) VALUES('V006')");
    }
  });
  await health(automationApp, 'ready');
  pass('Automation requires V006 for readiness');
  await db('automation', async (client) => {
    const indexes = await client.query(
      "SELECT indexdef FROM pg_indexes WHERE schemaname='public' AND indexname='ix_inbox_events_finance_terminal'",
    );
    assert.equal(indexes.rowCount, 1);
    assert.match(indexes.rows[0].indexdef, /ClosureCancelled/);
    assert.match(indexes.rows[0].indexdef, /FinanceClosed/);
  });
  pass('Automation V006 terminal inbox lookup index is present after migration/replay');
  const travel = apps.find((a) => a.service === 'travel');
  await db('travel', async (client) => {
    await client.query('ALTER TABLE schema_migrations RENAME TO saved_migrations');
    try {
      assert.equal((await health(travel, 'ready', 503)).checks.migrations, 'missing');
    } finally {
      await client.query('ALTER TABLE saved_migrations RENAME TO schema_migrations');
    }
  });
  pass('thiếu migration trả HTTP 503');
  stage = 'paused-database-readiness';
  await docker(['pause', 'postgres']);
  try {
    await Promise.all(Array.from({ length: 10 }, () => health(travel, 'ready', 503)));
    await health(travel, 'live');
  } finally {
    await docker(['unpause', 'postgres']);
  }
  pass('DB treo: 10 readiness đồng thời hoàn tất <3 giây, liveness vẫn sống');
  stage = 'database-outage-readiness';
  await provider.onApplicationShutdown();
  provider = undefined;
  console.log('db:test: cố ý dừng PostgreSQL để kiểm tra outage/recovery.');
  await docker(['stop', 'postgres']);
  for (const app of apps.filter((a) => a.service)) await health(app, 'ready', 503);
  stage = 'database-restart';
  await startTestService(project, 'postgres');
  await waitForDatabase('identity');
  stage = 'database-recovery-readiness';
  for (const app of apps.filter((a) => a.service)) await health(app, 'ready');
  await db('travel', async (client) => {
    assert.equal(
      (await client.query('SELECT count(*)::int AS n FROM provider_probe')).rows[0].n,
      1,
    );
    await client.query('DROP TABLE provider_probe');
  });
  pass('DB stop/start: 503 → 200, dữ liệu còn nguyên');
  console.log(`PASS ${checks} nhóm kiểm thử database tích hợp.`);
}

try {
  await main();
} catch (error) {
  console.error(
    `FAIL db:test [${stage}]:`,
    safeError(error),
    error instanceof assert.AssertionError ? error.message : '',
  );
  reportAppDiagnostics();
  await reportDockerDiagnostics();
  process.exitCode = 1;
} finally {
  await Promise.all(
    children.map(
      (child) =>
        new Promise((resolve) => {
          if (child.exitCode !== null || child.signalCode !== null) {
            resolve();
            return;
          }
          const timer = setTimeout(() => child.kill('SIGKILL'), 5000);
          child.once('exit', () => {
            clearTimeout(timer);
            resolve();
          });
          if (child.connected) child.send('shutdown');
          else child.kill();
        }),
    ),
  );
  await provider?.onApplicationShutdown();
  // Only destroy the unique project generated by this invocation.
  if (created && /^wolfari-test-[a-f0-9]{12}$/.test(project))
    await docker(['down', '--volumes']).catch(() => {
      console.error(`Không dọn được project thử nghiệm ${project}.`);
      process.exitCode = 1;
    });
  if (directory) await rm(directory, { recursive: true, force: true });
}
