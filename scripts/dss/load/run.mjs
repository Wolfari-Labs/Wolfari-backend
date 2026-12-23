import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, statSync, statfsSync, writeFileSync } from 'node:fs';
import { availableParallelism, cpus, release, totalmem } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { parseArgs } from 'node:util';

const { values } = parseArgs({
  options: {
    suite: { type: 'string' },
    env: { type: 'string' },
    snapshot: { type: 'string' },
    osrm: { type: 'string' },
    help: { type: 'boolean' },
  },
});
if (values.help) {
  console.log(
    'node scripts/dss/load/run.mjs --suite engine | --suite catalog --env <isolated-loopback-env> --snapshot <active-candidate-uuid> [--osrm <loopback-url>]',
  );
} else {
  if (!['engine', 'catalog'].includes(values.suite))
    throw Error('Specify --suite engine or --suite catalog');
  if (values.suite === 'engine' && (values.env || values.snapshot || values.osrm))
    throw Error('Engine is an in-process synthetic test');
  await run();
}

function fingerprint() {
  const files = [];
  function walk(path) {
    if (statSync(path).isDirectory()) {
      for (const name of readdirSync(path)) if (name !== 'node_modules') walk(join(path, name));
    } else files.push(relative('.', path).replaceAll('\\', '/'));
  }
  const roots = [
    'package.json',
    'pnpm-lock.yaml',
    'scripts/dss/load',
    'scripts/dss/verification/reference.ts',
    'packages/dss-core/src',
    'packages/dss-core/dist',
  ];
  if (values.suite === 'engine') {
    for (const name of ['search-pool', 'search-worker']) {
      roots.push(
        'apps/travel-intelligence-service/src/dss/' + name + '.ts',
        'apps/travel-intelligence-service/dist/dss/' + name + '.js',
      );
    }
  } else {
    roots.push(
      'docs/implementation/travel-dss/evidence/P1-DATA-MANIFEST.json',
      'docs/implementation/travel-dss/evidence/P1-07-smoke.json',
      'scripts/poi/poi-db.mjs',
      'scripts/migrations.mjs',
      'scripts/config.mjs',
    );
    for (const name of ['poi-catalog', 'poi-query', 'dss-search', 'dss-route', 'dss-route-config']) {
      roots.push(
        'apps/travel-intelligence-service/src/' + name + '.ts',
        'apps/travel-intelligence-service/dist/' + name + '.js',
      );
    }
  }
  for (const path of roots) walk(path);
  const digest = createHash('sha256');
  for (const path of files.sort()) {
    digest.update(path + '\0');
    digest.update(createHash('sha256').update(readFileSync(path)).digest());
  }
  const head = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  return { head, files: files.length, sha256: digest.digest('hex') };
}

function summary(rows) {
  const groups = new Map();
  for (const row of rows) {
    const key = row.group + '/' + row.status;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row.latency_ms);
  }
  return Object.fromEntries(
    [...groups].map(([key, samples]) => {
      samples.sort((a, b) => a - b);
      const q = (p) => samples[Math.ceil(samples.length * p) - 1];
      return [key, { n: samples.length, p50_ms: q(0.5), p95_ms: q(0.95), max_ms: samples.at(-1) }];
    }),
  );
}

async function run() {
  const start = new Date().toISOString();
  const before = fingerprint();
  const dir = resolve('.local/dss/artifacts/load');
  mkdirSync(dir, { recursive: true });
  const filename = join(dir, start.replace(/[^0-9TZ]/g, '') + '-' + values.suite + '.json');
  const rows = [];
  const cpu = process.cpuUsage();
  const histogram = monitorEventLoopDelay({ resolution: 10 });
  histogram.enable();
  let failure, details;
  try {
    const record = (row) => rows.push(row);
    if (values.suite === 'engine') {
      const { engineSuite } = await import('./engine.mjs');
      details = await engineSuite(record);
    } else {
      const { catalogSuite } = await import('./catalog.mjs');
      details = await catalogSuite(record, values);
    }
  } catch (error) {
    failure = String(error.message).replace(
      /postgres(?:ql)?:\/\/[^\s]+/gi,
      '[redacted database URL]',
    );
  }
  histogram.disable();
  const rss = process.resourceUsage().maxRSS * 1024;
  const usage = process.cpuUsage(cpu);
  const filesystem = statfsSync('.');
  const after = fingerprint();
  if (before.head !== after.head || before.sha256 !== after.sha256)
    failure = 'Measured inputs changed during the run';
  const report = {
    schema: 'dss-load-v1',
    suite: values.suite,
    start,
    end: new Date().toISOString(),
    command: ['node', 'scripts/dss/load/run.mjs', ...process.argv.slice(2)],
    before,
    after,
    status: failure ? 'FAIL' : 'PASS',
    exit: failure ? 1 : 0,
    node: process.version,
    platform: process.platform,
    os: release(),
    cpu: cpus()[0]?.model,
    logical_cpus_available: availableParallelism(),
    host_memory_bytes: totalmem(),
    worktree_filesystem_available_bytes: filesystem.bavail * filesystem.bsize,
    node_process_cpu_us: usage,
    node_process_peak_rss_bytes: rss,
    event_loop_delay_max_ms: histogram.max / 1e6,
    event_loop_delay_p95_ms: histogram.percentile(95) / 1e6,
    details,
    failure,
    summary: summary(rows),
    samples: rows,
  };
  const bytes = JSON.stringify(report, null, 2) + '\n';
  writeFileSync(filename, bytes, { flag: 'wx' });
  console.log(
    JSON.stringify({
      report: relative('.', filename),
      sha256: createHash('sha256').update(bytes).digest('hex'),
      status: report.status,
      failure,
      groups: report.summary,
    }),
  );
  process.exitCode = report.exit;
}
