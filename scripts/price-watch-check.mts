import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { parseEnv } from 'node:util';
import { checkPriceWatch } from '../apps/automation-service/src/price-watch/price-watch-settings.ts';

const args = process.argv.slice(2);
if (args[0] === '--') args.shift();
if (args.length && !(args.length === 2 && args[0] === '--env-file' && args[1])) {
  console.error('Usage: pnpm price-watch:check [--env-file PATH]');
  process.exitCode = 1;
} else {
  const path = resolve(args[1] ?? 'apps/automation-service/.env');
  const values = await readFile(path, 'utf8')
    .then(parseEnv)
    .catch(() => undefined);
  if (!values) {
    console.error('Unable to read Automation environment file');
    process.exitCode = 1;
  } else {
    try {
      console.log(JSON.stringify(checkPriceWatch(values), null, 2));
    } catch (error) {
      console.error('INVALID', (error as Error).message);
      process.exitCode = 1;
    }
  }
}
