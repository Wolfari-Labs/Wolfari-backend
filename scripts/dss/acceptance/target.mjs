import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { parseEnv } from 'node:util';
import pg from 'pg';

export const scope = ['01', '22', '31', '46', '48', '79'];
export const evidence = resolve('docs/implementation/travel-dss/evidence');
export const candidate = 'bd86c923-b63b-4d2f-89f8-7d350a05b483';
export const version = 'dss-6a04287359b8-v1';
export const catalogRevision = '6a04287359b8203b162b708c176df7ee30e4935c2b5c2ebc9db2ca5684071296';
const osrmImage = 'sha256:855614a38f464b0558a2ad6eaa7cb8c139f39887da9b38b485ce453c6e6e6124';
export const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');

export async function fileHash(path) {
  const h = createHash('sha256');
  for await (const chunk of createReadStream(path)) h.update(chunk);
  return h.digest('hex');
}

function inspect(name, port) {
  assert.match(name, /^wolfari-dss-p3-[a-z0-9-]+$/);
  // Never print the unfiltered inspect output. It can contain Docker environment values.
  const [container] = JSON.parse(execFileSync('docker', ['inspect', name], { encoding: 'utf8' }));
  assert.equal(container.Config.Labels['wolfari.dss.scope'], 'p3-isolated');
  assert.equal(container.State.Status, 'running');
  const endpoints = container.NetworkSettings.Ports[port + '/tcp'];
  assert.equal(endpoints.length, 1);
  assert.equal(endpoints[0].HostIp, '127.0.0.1');
  return { container, port: endpoints[0].HostPort };
}

export async function loadTarget(configPath) {
  assert.ok(configPath, 'DSS_ACCEPTANCE_CONFIG must identify a private acceptance target');
  const config = JSON.parse(await readFile(configPath, 'utf8'));
  const db = inspect(config.postgresContainer, 5432);
  const route = inspect(config.osrmContainer, 5000);
  const dataMount = db.container.Mounts.find(m => m.Destination === '/var/lib/postgresql/data');
  assert.equal(dataMount?.Type, 'volume');
  assert.match(dataMount.Name, /^wolfari-dss-p3-[a-z0-9-]+$/);
  assert.equal(route.container.Image, osrmImage);
  assert.deepEqual(route.container.Config.Cmd, ['osrm-routed', '--algorithm', 'mld', '/data/vietnam-latest.osrm']);
  const mount = route.container.Mounts.find(m => m.Destination === '/data');
  assert.equal(mount?.RW, false);
  assert.equal(mount.Type, 'bind');
  const dbUrl = new URL(parseEnv(await readFile(config.travelEnv, 'utf8')).DATABASE_URL);
  assert.equal(dbUrl.hostname, '127.0.0.1');
  assert.equal(dbUrl.port, db.port);
  assert.equal(dbUrl.pathname, '/travel_db');
  assert.equal(dbUrl.username, 'travel_app');
  const graphManifest = resolve(evidence, 'P1-07-graph.sha256');
  const graphRevision = await fileHash(graphManifest);
  const smoke = JSON.parse(await readFile(resolve(evidence, 'P1-07-smoke.json'), 'utf8'));
  assert.equal(smoke.graphRevision, graphRevision);
  assert.deepEqual(smoke.results.map(r => r.code), scope);
  const client = new pg.Client({ connectionString: dbUrl.href });
  await client.connect();
  try {
    const { rows } = await client.query('SELECT id,version FROM poi_snapshots WHERE is_active');
    assert.deepEqual(rows, [{ id: candidate, version }]);
  } finally { await client.end(); }
  // Docker Desktop reports Linux-style host mounts. The operator supplies its actual host path.
  const hostPath = resolve(config.graphDir).replaceAll('\\', '/').toLowerCase();
  const mounted = mount.Source.replaceAll('\\', '/').toLowerCase().replace(/^\/run\/desktop\/mnt\/host\/([a-z])\//, '$1:/');
  assert.equal(mounted, hostPath);
  const lines = (await readFile(graphManifest, 'utf8')).trim().split(/\r?\n/);
  assert.equal(lines.length, 26);
  for (const line of lines) {
    const [digest, , name] = line.split(' ');
    assert.match(name, /^vietnam-latest\.osrm\.[a-zA-Z0-9_]+$/);
    assert.equal(await fileHash(resolve(config.graphDir, name)), digest);
  }
  return {
    databaseUrl: dbUrl.href, osrm: 'http://127.0.0.1:' + route.port,
    graphRevision, profileRevision: smoke.profileRevision, centers: smoke.results, graphDir: config.graphDir,
    report: resolve(config.report), pgId: db.container.Id, osrmId: route.container.Id,
  };
}
