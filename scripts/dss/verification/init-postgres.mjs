// Provision only this isolated target. Rerunning resumes the same labeled container.
import { randomBytes, createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';

const name = 'wolfari-dss-p1-postgres';
const volume = 'wolfari-dss-p1-postgres-data';
const port = 35432;
const label = 'wolfari.dss.run=PG-P1-001';
const digest = 'postgres@sha256:b0f9560a2de083e2cc7382e75f808c7381a32852a7ec49117deedb300e552b24';
const repo = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim();
const local = resolve(process.argv[2] ?? repo, '.local/dss/pg17');
const docker = (...args) =>
  execFileSync('docker', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const services = ['identity', 'trip', 'travel', 'finance', 'automation'];
const secret = () => randomBytes(32).toString('hex');
const init = resolve(repo, 'infrastructure/docker/init-databases.sh');
const hash = createHash('sha256').update(readFileSync(init)).digest('hex');
const config = resolve(local, 'bootstrap.env');
const urls = resolve(local, 'connections.env');
const ids = docker('ps', '-a', '--filter', 'name=^/' + name + '$', '--format', '{{.ID}}');
const foundVolume = docker(
  'volume',
  'ls',
  '--filter',
  'name=^' + volume + '$',
  '--format',
  '{{.Name}}',
);
if (!ids) {
  if (foundVolume || existsSync(config) || existsSync(urls))
    throw Error('Inspect previous initialization artifacts before retry');
  mkdirSync(local, { recursive: true });
  const env = ['POSTGRES_USER=postgres', 'POSTGRES_DB=postgres', 'POSTGRES_PASSWORD=' + secret()];
  const connections = [];
  for (const service of services) {
    const pass = secret();
    const user = service + '_app';
    env.push(
      service.toUpperCase() + '_DB_USER=' + user,
      service.toUpperCase() + '_DB_PASSWORD=' + pass,
    );
    connections.push(
      service.toUpperCase() +
        '_DATABASE_URL=postgresql://' +
        user +
        ':' +
        pass +
        '@127.0.0.1:' +
        port +
        '/' +
        service +
        '_db',
    );
  }
  writeFileSync(config, env.join('\n') + '\n', { flag: 'wx', mode: 0o600 });
  writeFileSync(urls, connections.join('\n') + '\n', { flag: 'wx', mode: 0o600 });
  docker('volume', 'create', '--label', label, volume);
  docker(
    'run',
    '--pull=never',
    '-d',
    '--name',
    name,
    '--label',
    label,
    '--label',
    'wolfari.init.sha256=' + hash,
    '--env-file',
    config,
    '--publish',
    '127.0.0.1:' + port + ':5432',
    '--mount',
    'type=volume,src=' + volume + ',dst=/var/lib/postgresql/data',
    '--mount',
    'type=bind,src=' + init + ',dst=/docker-entrypoint-initdb.d/10-init-databases.sh,readonly',
    digest,
  );
} else {
  const observed = docker(
    'inspect',
    '--format',
    '{{index .Config.Labels "wolfari.dss.run"}} {{index .Config.Labels "wolfari.init.sha256"}} {{.Config.Image}}',
    name,
  );
  if (observed !== 'PG-P1-001 ' + hash + ' ' + digest || !existsSync(urls))
    throw Error('Target identity/credentials changed');
  if (docker('inspect', '--format', '{{.State.Running}}', name) !== 'true') docker('start', name);
}
for (let attempt = 0; attempt < 45; attempt++) {
  try {
    const result = docker(
      'exec',
      name,
      'psql',
      '-U',
      'postgres',
      '-d',
      'postgres',
      '-AtX',
      '-c',
      "SELECT datname||'/'||pg_get_userbyid(datdba) FROM pg_database WHERE datname IN ('travel_db','trip_db') ORDER BY datname",
    );
    if (
      result.split(/\r?\n/).join(',') === 'travel_db/travel_app,trip_db/trip_app' &&
      docker('port', name, '5432/tcp') === '127.0.0.1:' + port
    ) {
      console.log(name, '127.0.0.1:' + port, 'travel_db/travel_app trip_db/trip_app', 'READY');
      process.exit(0);
    }
  } catch {}
  await wait(1000);
}
throw Error('Isolated PostgreSQL startup not confirmed; inspect container before retry');
