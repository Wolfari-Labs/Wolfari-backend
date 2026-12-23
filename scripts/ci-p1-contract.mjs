// Validate data from the Web checkout without installing or executing peer code.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

// The operator console lives in Wolfari-Labs/web-admin, whose own CI checks this contract.
const elsewhere = ['admin'];

export function compareSources(all, manifest) {
  const specs = all.filter(
    ({ file }) => !elsewhere.includes(file.replace(/\.openapi\.(json|ya?ml)$/, '')),
  );
  if (!specs.length || specs.length !== Object.keys(manifest).length)
    throw new Error('Web and Backend API module counts differ.');
  for (const { file, text } of specs) {
    const name = file.replace(/\.openapi\.(json|ya?ml)$/, '');
    const entry = manifest[name];
    const hash = createHash('sha256').update(text.replaceAll('\r\n', '\n')).digest('hex');
    if (entry?.source !== 'Wolfari-backend/docs/api/' + file || entry.sha256 !== hash)
      throw new Error(
        'OpenAPI source mismatch for ' +
          name +
          '. Regenerate Web types and pin the matching Web commit in the PR.',
      );
  }
}

if (import.meta.main) {
  const web = process.argv[2];
  const source = 'src/lib/api/generated/source-manifest.json';
  const manifest = JSON.parse(
    execFileSync('git', ['-C', web, 'show', 'HEAD:' + source], { encoding: 'utf8' }),
  );
  const specs = readdirSync('docs/api')
    .filter((file) => /\.openapi\.(json|ya?ml)$/.test(file))
    .map((file) => ({ file, text: readFileSync(join('docs/api', file), 'utf8') }));
  compareSources(specs, manifest);
  console.log(
    'Verified ' +
      Object.keys(manifest).length +
      ' Backend OpenAPI sources against the Web manifest.',
  );
}
