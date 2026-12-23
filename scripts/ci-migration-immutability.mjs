// CI passes the trusted base commit of the pull request. Compare its published bytes to the
// actual candidate, including moves/deletions and attempts to update both SQL and its manifest.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { appNames, services, root } from './config.mjs';
import { migrationFiles } from './migrations.mjs';

const published = /^apps\/[a-z-]+\/migrations\/V\d{3}\.sql$/;
const git = (...args) =>
  execFileSync('git', args, { cwd: root, stdio: ['ignore', 'pipe', 'ignore'] });

export async function checkMigrationBase(base) {
  if (!/^[a-f0-9]{40}$/.test(base)) throw new Error('INVALID_MIGRATION_BASE');
  const paths = git('ls-tree', '-rz', '--name-only', base, '--', 'apps')
    .toString()
    .split('\0')
    .filter((path) => published.test(path));
  if (!paths.length) throw new Error('MISSING_MIGRATION_BASE');
  // One transition between two exact, content-addressed sets. Any other base or candidate
  // must preserve every published file byte-for-byte, including future forward migrations.
  const tree = git('ls-tree', '-r', base, '--', 'apps')
    .toString()
    .split('\n')
    .filter((line) => published.test(line.split('\t')[1]))
    .sort();
  const fingerprint = (lines) =>
    createHash('sha256')
      .update(lines.join('\n') + '\n')
      .digest('hex');
  if (fingerprint(tree) === 'aa270dac195cb114f23f7ebeda27f1f86561b50ab8283c0cb095a9db190134c6') {
    const next = [];
    for (const service of services) {
      for (const file of await migrationFiles(service)) {
        next.push(
          file.sha256 + '  apps/' + appNames[service] + '/migrations/' + file.version + '.sql',
        );
      }
    }
    if (
      fingerprint(next.sort()) ===
      '600204631a6f1f9e8d4ea38c34314870f35b5c6dbcadc0010687488ba0d8b75c'
    )
      return next.length;
  }
  // Read bytes from Git in a single process, including on Windows. SQL files are -text.
  const previous = execFileSync('git', ['cat-file', '--batch'], {
    cwd: root,
    input: paths.map((path) => base + ':' + path + '\n').join(''),
    maxBuffer: 32 * 1024 * 1024,
  });
  let offset = 0;
  for (const path of paths) {
    const end = previous.indexOf(10, offset);
    const header = previous
      .subarray(offset, end)
      .toString()
      .match(/^[a-f0-9]{40} blob (\d+)$/);
    if (end < 0 || !header) throw new Error('INVALID_MIGRATION_BASE');
    const size = Number(header[1]);
    const original = previous.subarray(end + 1, end + 1 + size);
    offset = end + 2 + size;
    const candidate = await readFile(resolve(root, path)).catch(() => null);
    if (!candidate?.equals(original)) throw new Error('PUBLISHED_MIGRATION_CHANGED: ' + path);
  }
  for (const service of services) await migrationFiles(service);
  return paths.length;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const count = await checkMigrationBase(process.argv[2]);
    console.log('PASS ' + count + ' SQL migrations verified against trusted base and manifests');
  } catch (error) {
    console.error(
      /^(PUBLISHED_MIGRATION_CHANGED: |(INVALID|MISSING)_MIGRATION_BASE|CHECKSUM_MISMATCH: )/.test(
        error.message,
      )
        ? error.message
        : 'MIGRATION_BASE_CHECK_FAILED',
    );
    process.exitCode = 1;
  }
}
