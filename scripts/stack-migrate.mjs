// One-shot `migrate` container of compose.stack.yml: applies every service's checked migrations.
// Each service is migrated with its own role, exactly like `pnpm db:migrate`.
import { services } from './config.mjs';
import { migrate, migrationFiles, safeError } from './migrations.mjs';

try {
  for (const service of services) {
    const url = process.env[`${service.toUpperCase()}_DATABASE_URL`];
    if (!url) throw new Error(`MISSING_DATABASE_URL: ${service}`);
    const applied = await migrate(service, url, await migrationFiles(service));
    console.log(`${service}: ${applied.join(', ')}`);
  }
} catch (error) {
  console.error(safeError(error));
  process.exitCode = 1;
}
