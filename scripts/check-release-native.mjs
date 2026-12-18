// Run against the frozen Linux install in CI and before preparing or reusing a release.
import { createRequire } from 'node:module';
import { DuckDBInstance } from '@duckdb/node-api';
import { validatePlatform } from './trial-export.mjs';

const platform = validatePlatform(process.argv[2]);
if (process.versions.node.split('.')[0] !== '24') throw new Error('Node 24 required');
const requireFrom = (app) => createRequire(new URL('../apps/' + app + '/package.json', import.meta.url));
createRequire(import.meta.url)('pg');
const argon2 = requireFrom('identity-service')('argon2');
const hash = await argon2.hash('release-probe');
if (!(await argon2.verify(hash, 'release-probe'))) throw new Error('argon2 verification failed');
for (const app of ['identity-service', 'finance-service', 'trip-workspace-service']) {
  const sharp = requireFrom(app)('sharp');
  const png = await sharp({ create: { width: 1, height: 1, channels: 3, background: '#fff' } })
    .png().toBuffer();
  if (!png.length) throw new Error('sharp failed for ' + app);
}
const db = await DuckDBInstance.create(':memory:');
try {
  const connection = await db.connect();
  try {
    const rows = (await connection.runAndReadAll('SELECT 1 AS probe')).getRowObjects();
    if (rows[0]?.probe !== 1) throw new Error('DuckDB query failed');
  } finally {
    connection.closeSync();
  }
} finally {
  db.closeSync();
}
console.log('PASS ' + platform + ' Node 24, pg, argon2, sharp (3 apps), DuckDB');
