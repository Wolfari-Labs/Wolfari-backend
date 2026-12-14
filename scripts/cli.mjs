import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import {
  root,
  services,
  apps,
  appNames,
  readEnv,
  initLocalEnvironment,
  configureLocalFlightPriceWatch,
} from './config.mjs';
import { compose, infrastructureCheck } from './infrastructure.mjs';
import {
  connectDatabase,
  databaseTargets,
  doctor,
  migrateAll,
  repair,
  safeError,
} from './migrations.mjs';

async function main() {
  const [command, ...args] = process.argv.slice(2);
  if (command === 'price-watch:setup') {
    await configureLocalFlightPriceWatch();
    console.log('Đã bật theo dõi giá vé qua SearchApi. Khởi động lại pnpm dev để áp dụng.');
    return;
  }
  if (command === 'env:init') {
    const tracking = await initLocalEnvironment({ searchApiKey: process.env.SEARCHAPI_API_KEY });
    console.log('Cấu hình local đã sẵn sàng.');
    if (tracking) console.log('Theo dõi giá vé qua SearchApi đã bật.');
    return;
  }
  if (command?.startsWith('infra:')) {
    if (args.length) throw new Error('Lệnh hạ tầng không nhận tham số.');
    const env = await readEnv(resolve(root, '.env'));
    if (command === 'infra:up') {
      await compose(env, ['up', '-d', '--wait', '--wait-timeout', '180']);
      await infrastructureCheck(env);
    } else if (command === 'infra:down') await compose(env, ['down']);
    else if (command === 'infra:check') await infrastructureCheck(env);
    else throw new Error('Lệnh hạ tầng không hợp lệ.');
    return;
  }
  if (command === 'dev:check') {
    let pending = [];
    for (const app of apps) {
      const env = await readEnv(resolve(root, 'apps', app.name, '.env'));
      for (const endpoint of [
        'live',
        ...(app.service || app.name === 'api-gateway' ? ['ready'] : []),
      ]) {
        pending.push({
          app: app.name,
          endpoint,
          url: `http://127.0.0.1:${env[app.portKey]}/health/${endpoint}`,
        });
      }
    }
    const deadline = Date.now() + 20_000;
    while (pending.length && Date.now() < deadline) {
      await Promise.all(
        pending.map(async (check) => {
          try {
            const response = await fetch(check.url, { signal: AbortSignal.timeout(2000) });
            const body = await response.json();
            if (response.ok && body.service === check.app && body.status === 'ok')
              check.passed = true;
          } catch {
            /* App may still be starting; retry within the shared deadline. */
          }
        }),
      );
      for (const check of pending.filter((item) => item.passed))
        console.log(`PASS ${check.app} /health/${check.endpoint}`);
      pending = pending.filter((item) => !item.passed);
      if (pending.length) await new Promise((resolve) => setTimeout(resolve, 250));
    }
    if (pending.length)
      throw new Error(
        `HEALTH_CHECK_FAILED: ${pending.map((item) => `${item.app}/${item.endpoint}`).join(', ')}`,
      );
    return;
  }
  if (!['db:status', 'db:migrate', 'db:inspect', 'db:doctor', 'db:repair'].includes(command))
    throw new Error('Lệnh không hợp lệ.');
  let selected = services;
  let apply = false;
  let json = false;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--service' && selected === services && services.includes(args[i + 1]))
      selected = [args[++i]];
    else if (args[i] === '--apply' && command === 'db:repair' && !apply) apply = true;
    else if (args[i] === '--json' && ['db:repair', 'db:doctor'].includes(command) && !json)
      json = true;
    else throw new Error('INVALID_DATABASE_ARGUMENTS');
  }
  if (
    command === 'db:repair' &&
    (selected.length !== 1 || !['trip', 'automation'].includes(selected[0]))
  )
    throw new Error('REPAIR_REQUIRES_TRIP_OR_AUTOMATION');
  const targets = await databaseTargets(
    selected,
    async (service) =>
      (await readEnv(resolve(root, 'apps', appNames[service], '.env'))).DATABASE_URL,
  );
  if (command === 'db:migrate') return migrateAll(targets);
  const reports = [];
  for (const target of targets) {
    const { service, connectionString } = target;
    if (command === 'db:inspect') {
      const client = await connectDatabase(service, connectionString);
      try {
        const result = await client.query(
          await readFile(resolve(root, 'infrastructure/postgres/inspect-schema.sql'), 'utf8'),
        );
        console.log(
          service,
          JSON.stringify(
            result.map((r) => r.rows),
            null,
            2,
          ),
        );
      } finally {
        await client.end();
      }
      continue;
    }
    try {
      const report = command === 'db:repair' ? await repair(target, apply) : await doctor(target);
      if (report.legacy === 'AUTOMATION_V007' && report.applied.length === 7)
        report.warning = 'V008_INVALIDATES_OLD_DEVICE_TOKENS';
      reports.push(report);
      if (
        command !== 'db:repair' &&
        (report.legacy || (command === 'db:doctor' && report.pending.length))
      )
        process.exitCode = 1;
    } catch (e) {
      reports.push({ service, status: 'ERROR', error: safeError(e) });
      process.exitCode = 1;
    }
  }
  if (json) console.log(JSON.stringify({ command, apply, reports }));
  else
    for (const r of reports) {
      console.log(
        r.service,
        r.status,
        r.error ??
          'applied=[' +
            r.applied.join(', ') +
            '] pending=[' +
            r.pending.join(', ') +
            '] baseline=' +
            r.baseline,
        r.legacy ?? '',
        r.repaired ? 'repaired=' + r.repaired : '',
        r.warning ?? '',
        command === 'db:repair' && !apply ? 'DRY_RUN' : '',
      );
    }
}
main().catch((error) => {
  console.error(safeError(error));
  process.exitCode = 1;
});
