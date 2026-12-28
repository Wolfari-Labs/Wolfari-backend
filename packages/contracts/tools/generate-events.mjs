import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compile } from 'json-schema-to-typescript';

const contractRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const outputFlag = process.argv.indexOf('--out');
const output = outputFlag >= 0 && process.argv[outputFlag + 1]
  ? resolve(process.argv[outputFlag + 1])
  : resolve(contractRoot, 'src/generated/events.ts');
await mkdir(dirname(output), { recursive: true });
for (const version of [1, 2, 3]) {
  const schemaPath = `schemas/events-v${version}.schema.json`;
  const schema = JSON.parse(await readFile(resolve(contractRoot, schemaPath), 'utf8'));
  const source = await compile(schema, `WolfariEventV${version}`, {
    bannerComment: `/* Generated from ${schemaPath}. Do not edit by hand. */`,
    style: { singleQuote: true, semi: true, tabWidth: 2 },
    unknownAny: true,
  });
  const destination = version === 1 ? output : resolve(dirname(output), `events-v${version}.ts`);
  await writeFile(destination, source, 'utf8');
}
