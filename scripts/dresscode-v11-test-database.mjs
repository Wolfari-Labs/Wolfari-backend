import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import pg from 'pg';
import { migrate, migrationFiles } from './migrations.mjs';

const exec = promisify(execFile);
async function docker(args) {
  try {
    return (await exec('docker', args, { timeout: 60_000, maxBuffer: 1024 * 1024 })).stdout.trim();
  } catch {
    throw new Error(`ISOLATED_DOCKER_${args[0].toUpperCase()}_FAILED`);
  }
}

/**
 * Creates a throwaway database on a random loopback port; never reads ambient DB URLs/config.
 * Close any caller-created pools before the callback returns. Do not log connectionString.
 */
export async function withIsolatedTripDatabase(run, { throughVersion } = {}) {
  const name = `wolfari-dresscode-v11-fixture-${randomUUID().slice(0, 8)}`;
  const password = randomUUID();
  let client;
  let started = false;
  try {
    await docker([
      'run', '--detach', '--rm', '--name', name, '--publish', '127.0.0.1::5432',
      '--env', 'POSTGRES_DB=trip_db', '--env', 'POSTGRES_USER=trip_app',
      '--env', `POSTGRES_PASSWORD=${password}`, 'postgres:17-alpine',
    ]);
    started = true;
    for (let attempt = 0; attempt < 80; attempt++) {
      try {
        // The image's temporary init server has only a Unix socket; wait for the final TCP server.
        await docker(['exec', name, 'pg_isready', '-h', '127.0.0.1', '-U', 'trip_app', '-d', 'trip_db']);
        break;
      } catch {
        if (attempt === 79) throw new Error('ISOLATED_POSTGRES_NOT_READY');
        await delay(100);
      }
    }
    const published = await docker(['port', name, '5432/tcp']);
    const port = /127\.0\.0\.1:(\d+)/.exec(published)?.[1];
    assert.ok(port, 'Expected an isolated random loopback port');
    const connectionString = `postgresql://trip_app:${password}@127.0.0.1:${port}/trip_db`;
    const files = await migrationFiles('trip');
    const lastIndex = throughVersion === undefined
      ? files.length - 1
      : files.findIndex((file) => file.version === throughVersion);
    assert.ok(lastIndex >= 0, 'Expected a known isolated fixture migration version');
    await migrate('trip', connectionString, files.slice(0, lastIndex + 1));
    client = new pg.Client({ connectionString });
    client.on('error', () => {});
    await client.connect();
    return await run({ client, connectionString, files });
  } finally {
    await client?.end().catch(() => {});
    if (started) await docker(['rm', '--force', name]);
  }
}
