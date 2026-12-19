import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
// @ts-expect-error JS operator tool has no declaration file.
import { exportable, exportRelease, validatePlatform } from './trial-export.mjs';

const backend = 'Wolfari-backend';
const web = 'Wolfari-web-new';

async function fixture(workspace: string, name: string) {
  const cwd = join(workspace, name);
  await mkdir(cwd);
  const git = (...args: string[]) =>
    execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true }).trim();
  git('init', '--quiet');
  for (const path of [
    'package.json',
    'scripts/trial.mjs',
    'scripts/cli-entrypoint.mjs',
    'scripts/trial-health.mjs',
    'scripts/check-release-native.mjs',
    'pnpm-lock.yaml',
    '.env',
    '.env.example',
  ]) {
    await mkdir(join(cwd, 'scripts'), { recursive: true });
    await writeFile(join(cwd, path), 'test');
    git('add', '-f', path);
  }
  git(
    '-c',
    'user.name=Fixture',
    '-c',
    'user.email=fixture@example.test',
    '-c',
    'commit.gpgsign=false',
    'commit',
    '--quiet',
    '-m',
    'isolated fixture',
  );
  await writeFile(join(cwd, 'untracked.txt'), 'ignored');
  const entries =
    name === web
      ? ['dist/index.html']
      : [
          ...[
            'automation-service',
            'api-gateway',
            'export-worker',
            'identity-service',
            'finance-service',
            'travel-intelligence-service',
            'trip-workspace-service',
          ].map((app) => 'apps/' + app + '/dist/main.js'),
          ...['contracts', 'common', 'database', 'dss-core'].map(
            (pkg) => 'packages/' + pkg + '/dist/index.js',
          ),
        ];
  for (const path of entries) {
    await mkdir(join(cwd, path, '..'), { recursive: true });
    await writeFile(join(cwd, path), 'built');
  }
  return git('rev-parse', 'HEAD');
}

describe('paired release handoff', () => {
  it('requires an explicit native Linux platform for prebuilt artifacts', () => {
    expect(validatePlatform('linux/amd64', 'linux', 'x64')).toBe('linux/amd64');
    expect(validatePlatform('linux/arm64', 'linux', 'arm64')).toBe('linux/arm64');
    for (const [target, os, arch] of [
      [undefined, 'linux', 'x64'],
      ['linux/arm64', 'linux', 'x64'],
      ['linux/amd64', 'linux', 'arm64'],
      ['linux/amd64', 'win32', 'x64'],
      ['linux/amd64', 'linux', 'ia32'],
      ['linux/x64', 'linux', 'x64'],
    ]) expect(() => validatePlatform(target, os, arch)).toThrow('native Linux');
  });

  it('excludes runtime data and credentials and preserves tracked templates and operator files', () => {
    for (const path of [
      '.env',
      '.env.production',
      'apps/api/.env',
      '.local/demo/accounts.json',
      'node_modules/a.js',
      'dist/main.js',
      'key.pem',
      'backup.age',
      '../secret',
      'C:/secret',
      '.npmrc',
      'foo/.env.local',
      'foo\\bar',
      '/root',
      '.git/config',
    ])
      expect(exportable(path)).toBe(false);
    for (const path of [
      '.env.example',
      'apps/api/.env.example',
      'deployment/backup.sh',
      'scripts/trial.mjs',
      'pnpm-lock.yaml',
    ])
      expect(exportable(path)).toBe(true);
  });

  it('pairs immutable SHAs and approved outputs, and rejects a dirty checkout or reused path', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'wolfari-export-test-'));
    try {
      const backendSha = await fixture(workspace, backend);
      const webSha = await fixture(workspace, web);
      const output = join(workspace, 'release.tar.gz');
      const platform = process.arch === 'arm64' ? 'linux/arm64' : 'linux/amd64';
      const linux = process.platform === 'linux';
      const opts = { backendSha, webSha, ...(linux && { prebuilt: true, platform }) };
      await expect(
        exportRelease(workspace, output, { backendSha, webSha, prebuilt: true }),
      ).rejects.toThrow('native Linux');
      await expect(
        exportRelease(workspace, output, { ...opts, webSha: '0'.repeat(40) }),
      ).rejects.toThrow('checkout SHA');
      const result = await exportRelease(workspace, output, opts);
      const receipt = JSON.parse(
        execFileSync('tar', ['-xOzf', output, 'release-manifest.json'], { encoding: 'utf8' }),
      );
      expect(receipt.kind).toBe(linux ? 'paired-prebuilt-v2' : 'paired-source-v1');
      expect(receipt.platform).toBe(linux ? platform : undefined);
      expect(receipt.repositories).toEqual({ [backend]: backendSha, [web]: webSha });
      expect(receipt.files[backend + '/.env.example']).toBeTruthy();
      expect(receipt.files[backend + '/scripts/cli-entrypoint.mjs']).toBeTruthy();
      expect(receipt.files[backend + '/scripts/trial-health.mjs']).toBeTruthy();
      expect(receipt.files[backend + '/.env']).toBeUndefined();
      expect(receipt.files[web + '/untracked.txt']).toBeUndefined();
      if (linux) {
        expect(receipt.files[web + '/dist/index.html']).toMatch(/^[a-f0-9]{64}$/);
        expect(receipt.files[backend + '/apps/api-gateway/dist/main.js']).toBeTruthy();
        const dest = join(workspace, 'verified');
        const verify = (sha: string) =>
          execFileSync(
            process.env.WOLFARI_TEST_ARCHIVE_PYTHON || 'python3',
            ['-I', 'deployment/verify-release.py', output, sha, backendSha, webSha, dest, platform],
            { stdio: 'pipe' },
          );
        expect(() => verify('0'.repeat(64))).toThrow();
        verify(result.sha256);
        expect(await readFile(join(dest, web, 'dist/index.html'), 'utf8')).toBe('built');
        await writeFile(join(dest, '.prepared'), result.sha256);
        verify(result.sha256);
        await writeFile(join(dest, web, 'dist/index.html'), 'changed');
        expect(() => verify(result.sha256)).toThrow();
      }
      await expect(exportRelease(workspace, output, opts)).rejects.toMatchObject({
        code: 'EEXIST',
      });
      await writeFile(join(workspace, web, 'package.json'), 'modified');
      await expect(exportRelease(workspace, output, opts)).rejects.toThrow('Tracked changes');
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  }, 30000);

  it.skipIf(process.platform !== 'linux')(
    'rehearses activation and failure without live services',
    () => {
      const output = execFileSync('bash', ['deployment/test-release.sh'], {
        encoding: 'utf8',
        stdio: 'pipe',
      });
      expect(output).toContain('PASS offline');
    },
  );
});
