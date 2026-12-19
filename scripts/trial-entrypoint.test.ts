import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
// @ts-expect-error CLI module has no declaration file.
import { initTrial } from './trial.mjs';

describe.skipIf(process.platform !== 'linux')('single-host release entrypoints', () => {
  let scratch: string;
  let cwd: string;
  let config: string;
  let linked: string;
  let actual: string;

  beforeAll(async () => {
    scratch = await mkdtemp(join(tmpdir(), 'wolfari-cli-'));
    const release = join(scratch, 'releases', 'fixture');
    await mkdir(release, { recursive: true });
    await symlink(process.cwd(), join(release, 'Wolfari-backend'));
    await symlink(release, join(scratch, 'current'));
    cwd = join(scratch, 'current', 'Wolfari-backend');
    linked = join(cwd, 'scripts/trial.mjs');
    actual = await realpath(linked);
    config = join(scratch, 'config');
    await initTrial(config, { production: true, publicUrl: 'https://release.fixture.org' });
    const smtp = join(config, 'apps/automation-service/.env');
    await writeFile(
      smtp,
      (await readFile(smtp, 'utf8')).replace(
        'SMTP_PASSWORD=""',
        'SMTP_PASSWORD="re_unit_test_key_0001"',
      ),
    );
  }, 15_000);

  afterAll(async () => {
    if (scratch) await rm(scratch, { recursive: true, force: true });
  });

  function run(...args: string[]) {
    const result = spawnSync(process.execPath, args, {
      cwd,
      env: { WOLFARI_CONFIG_DIR: config },
      encoding: 'utf8',
      timeout: 15_000,
    });
    expect(result.error).toBeUndefined();
    expect(result.signal).toBeNull();
    return result;
  }

  it.each(['relative', 'current', 'real'])(
    'executes checks and rejects bad commands via %s',
    (mode) => {
      const file = mode === 'relative' ? 'scripts/trial.mjs' : mode === 'current' ? linked : actual;
      const check = run(file, 'check');
      expect(check.status).toBe(0);
      expect(check.stdout).toContain(
        'PASS single-host-production config, paired secrets and migration checksums.',
      );
      const bad = run(file, '--invalid');
      expect(bad.status).toBe(1);
      expect(bad.stderr.trim()).toBe('UNKNOWN_TRIAL_COMMAND');
    },
    35_000,
  );

  it('does not invoke any CLI on import, even through current', () => {
    const urls = ['trial', 'production-readiness', 'trial-export'].map(
      (name) => pathToFileURL(join(cwd, 'scripts', name + '.mjs')).href,
    );
    const result = run(
      '--input-type=module',
      '-e',
      `for (const url of ${JSON.stringify(urls)}) await import(url); console.log("IMPORTED")`,
    );
    expect(result.status).toBe(0);
    expect(result.stdout.trim()).toBe('IMPORTED');
    expect(result.stderr).toBe('');
  }, 20_000);

  it('executes readiness and exporter through current without touching live services or Git', () => {
    // The isolated marker has a different origin, so readiness must stop before any network access.
    const ready = run(join(cwd, 'scripts/production-readiness.mjs'));
    expect(ready.status).toBe(1);
    expect(ready.stderr.trim()).toBe('FAIL production readiness at configuration');
    const exported = run(join(cwd, 'scripts/trial-export.mjs'), '--invalid');
    expect(exported.status).toBe(1);
    expect(exported.stderr).toContain('ERR_PARSE_ARGS_UNKNOWN_OPTION');
  }, 35_000);

  it('reports a thrown fetch safely at the CLI boundary', () => {
    const preload = 'globalThis.fetch = async () => { throw new Error("SENSITIVE_CANARY"); };';
    const result = run(
      '--import',
      'data:text/javascript,' + encodeURIComponent(preload),
      linked,
      'health',
    );
    expect(result.status).toBe(1);
    expect(result.stderr.trim()).toBe('HEALTH_FAILED:api-gateway:live:CONNECTION_FAILED');
    expect(result.stdout).toBe('');
  }, 20_000);

  it('starts the built export-worker on isolated loopback and serves its live contract', async () => {
    const reserve = createServer().listen(0, '127.0.0.1');
    await once(reserve, 'listening');
    const address = reserve.address();
    reserve.close();
    await once(reserve, 'close');
    if (!address || typeof address === 'string') throw new Error('Missing loopback test port');
    const file = join(config, 'apps/export-worker/.env');
    const before = await readFile(file, 'utf8');
    const isolated = before.replace(
      /^EXPORT_WORKER_PORT=.*$/m,
      'EXPORT_WORKER_PORT=' + address.port,
    );
    expect(isolated !== before).toBe(true);
    await writeFile(file, isolated);
    const unit = await readFile(join(cwd, 'deployment/wolfari@.service'), 'utf8');
    expect(unit).toMatch(/^WorkingDirectory=\/srv\/wolfari\/current\/Wolfari-backend$/m);
    expect(unit.match(/^ExecStart=.*$/gm)).toEqual([
      'ExecStart=/usr/bin/env node scripts/trial.mjs start %i',
    ]);
    const child = spawn(process.execPath, ['scripts/trial.mjs', 'start', 'export-worker'], {
      cwd,
      env: { WOLFARI_CONFIG_DIR: config },
      stdio: 'ignore',
      detached: true,
    });
    const closed = once(child, 'close');
    try {
      const deadline = Date.now() + 15_000;
      while (Date.now() < deadline && child.exitCode === null) {
        const response = await fetch(`http://127.0.0.1:${address.port}/health/live`, {
          signal: AbortSignal.timeout(500),
          redirect: 'error',
        }).catch(() => undefined);
        if (response) {
          expect(response.status).toBe(200);
          expect(await response.json()).toEqual({ status: 'ok', service: 'export-worker' });
          expect(child.exitCode).toBeNull();
          return;
        }
        await delay(100);
      }
      throw new Error('export-worker did not become live');
    } finally {
      child.kill('SIGTERM');
      const kill = setTimeout(() => {
        if (child.pid && child.exitCode === null) process.kill(-child.pid, 'SIGKILL');
      }, 5_000);
      try {
        await closed;
      } finally {
        clearTimeout(kill);
        await writeFile(file, before);
      }
    }
  }, 25_000);
});
