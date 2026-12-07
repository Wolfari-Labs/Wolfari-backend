import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { open, readdir, readFile, writeFile } from 'node:fs/promises';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { fileHash, loadTarget } from './target.mjs';

const { values } = parseArgs({options: { config: {type:'string'}, help: {type:'boolean'} }});
if (values.help) {
  console.log('node scripts/dss/acceptance/run.mjs --config <local-json>\nFields: postgresContainer, osrmContainer, travelEnv, graphDir, report. Use a fresh report path inside .local and labelled test containers with loopback-only ports.');
  process.exit(0);
}
assert.ok(values.config, 'Explicit --config required');
const configPath = resolve(values.config);
const cfg = JSON.parse(await readFile(configPath, 'utf8'));
const report = resolve(cfg.report);
assert.ok(report.split(/[\\/]/).includes('.local') && basename(report).endsWith('.json'));
assert.ok(!existsSync(report), 'Report already exists. Reconcile its Apply journal before starting another test.');
assert.ok(existsSync(dirname(report)), 'Create the configured local report directory');
const logPath = report.replace(/\.json$/i, '.log');
const receiptPath = report.replace(/\.json$/i, '.receipt.json');
assert.ok(!existsSync(logPath) && !existsSync(receiptPath), 'Use a new acceptance run ID');

async function fingerprint() {
  const files = ['scripts/trip-integration.mjs','package.json','pnpm-lock.yaml','scripts/config.mjs','scripts/infrastructure.mjs',
    'scripts/migrations.mjs','scripts/test-ports.mjs','docs/implementation/travel-dss/evidence/P1-07-smoke.json',
    'docs/implementation/travel-dss/evidence/P1-07-graph.sha256','docs/implementation/travel-dss/evidence/P1-DATA-MANIFEST.json'];
  async function walk(path) {
    for (const entry of await readdir(path, {withFileTypes:true})) {
      const file = join(path, entry.name);
      if (entry.isDirectory()) await walk(file);
      else if (entry.isFile()) files.push(file);
    }
  }
  for (const folder of ['apps','packages']) {
    for (const name of await readdir(folder)) {
      for (const sub of ['dist', 'src', 'migrations']) {
        const directory = join(folder, name, sub);
        if (existsSync(directory)) await walk(directory);
      }
    }
  }
  await walk('scripts/dss/acceptance');
  const digest = createHash('sha256');
  for (const file of files.sort()) digest.update(relative(process.cwd(),resolve(file)).replaceAll('\\','/')+'\0'+await fileHash(file)+'\n');
  return { sha: digest.digest('hex'), files: files.length, config: await fileHash(configPath) };
}
const before = await fingerprint();
const started = new Date().toISOString();
const head = execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim();
const log = await open(logPath, 'wx');
let result = null;
try {
  const child = spawn(process.execPath, ['scripts/trip-integration.mjs', '--dss-acceptance'], {
    stdio:['ignore',log.fd,log.fd], env:{...process.env,DSS_ACCEPTANCE_CONFIG:configPath}, windowsHide:true,
  });
  result = await new Promise((ok,fail) => { child.once('error',fail); child.once('exit',ok); });
} finally {
  await log.close();
  const after = await fingerprint();
  let sameTarget = false;
  if (result === 0) {
    try {
      const target = await loadTarget(configPath);
      const live = JSON.parse(await readFile(report, 'utf8'));
      sameTarget = target.pgId === live.postgresContainer && target.osrmId === live.osrmContainer &&
        target.graphRevision === live.graph && target.profileRevision === live.profile;
    } catch (error) {
      console.error('Acceptance target recheck failed:', error.code ?? error.name);
    }
  }
  const stable = before.sha === after.sha && before.config === after.config && sameTarget;
  const receipt = { command:['node','scripts/dss/acceptance/run.mjs','--config',configPath],
    started, ended:new Date().toISOString(), head, before, after, sameTarget, stable, exit:result, logHash:await fileHash(logPath),
    reportHash:existsSync(report) ? await fileHash(report) : null };
  await writeFile(receiptPath,JSON.stringify(receipt,null,2)+'\n',{flag:'wx'});
  console.log(JSON.stringify(receipt));
  process.exitCode = stable && result === 0 ? 0 : 1;
}
