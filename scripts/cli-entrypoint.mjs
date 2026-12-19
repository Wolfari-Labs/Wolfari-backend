import { existsSync, realpathSync } from 'node:fs';

// Node 24.0 and 24.1 predate import.meta.main. Their ESM loader resolves
// symlinks before setting import.meta.filename, while argv retains the alias.
export function isEntrypoint(meta) {
  if (typeof meta.main === 'boolean') return meta.main;
  const entry = process.argv[1];
  return Boolean(entry && existsSync(entry) && realpathSync(entry) === meta.filename);
}
