// One-shot `migrate` container of compose.stack.yml: applies every service's checked migrations.
// Each service is migrated with its own role, exactly like `pnpm db:migrate`.
import { services } from './config.mjs';
import { databaseTargets, migrateAll, safeError } from './migrations.mjs';

try {
  const targets = await databaseTargets(services, (service) => {
    const url = process.env[`${service.toUpperCase()}_DATABASE_URL`];
    if (!url) throw new Error('MISSING_DATABASE_URL');
    return url;
  });
  await migrateAll(targets);
} catch (error) {
  console.error(safeError(error));
  process.exitCode = 1;
}
