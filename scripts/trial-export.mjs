// Run in CI after both frozen-lockfile builds. Sources come from pinned Git blobs,
// never from ignored or untracked working-tree files. Dist is the only opt-in input.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  copyFile,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
} from 'node:fs/promises';
import { constants } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { isEntrypoint } from './cli-entrypoint.mjs';

const backend = 'Wolfari-backend';
const web = 'Wolfari-web-new';
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
const builds = {
  [backend]: [
    ...[
      'api-gateway',
      'automation-service',
      'export-worker',
      'finance-service',
      'identity-service',
      'travel-intelligence-service',
      'trip-workspace-service',
    ].map((name) => ['apps/' + name + '/dist', 'main.js']),
    ...['common', 'contracts', 'database', 'dss-core'].map((name) => [
      'packages/' + name + '/dist',
      'index.js',
    ]),
  ],
  [web]: [['dist', 'index.html']],
};

export function exportable(path) {
  return (
    Boolean(path) &&
    !/(^|\/)(\.git|\.local|\.cache|\.pnpm-store|node_modules|dist|dist-deploy|coverage|playwright-report|test-results)(\/|$)/i.test(
      path,
    ) &&
    !/(^|\/)\.env(?!\.example$|\.sample$|\.template$)[^/]*(\/|$)/i.test(path) &&
    !/\.(pem|key|p12|pfx|age|dump|backup|pgpass|kdbx)$/i.test(path) &&
    !/(^|\/)(id_rsa|id_ed25519|\.npmrc|\.netrc)(\/|$)/i.test(path) &&
    !path.includes('..') &&
    !/[:\\\r\n\t]/.test(path) &&
    !path.split('/').some((part) => !part || part === '.')
  );
}

export function validatePlatform(target, os = process.platform, arch = process.arch) {
  const expected = { 'linux/amd64': 'x64', 'linux/arm64': 'arm64' };
  if (!Object.hasOwn(expected, target) || os !== 'linux' || arch !== expected[target])
    throw new Error('Prebuilt release requires a matching native Linux platform');
  return target;
}

export async function exportRelease(workspace, output, { backendSha, webSha, prebuilt = false, platform }) {
  if (!isAbsolute(output) || !output.endsWith('.tar.gz'))
    throw new Error('Use an absolute .tar.gz path');
  if (prebuilt) validatePlatform(platform);
  else if (platform !== undefined) throw new Error('Only prebuilt releases have a target platform');
  const scratch = await mkdtemp(join(tmpdir(), 'wolfari-release-'));
  const tree = join(scratch, 'tree');
  const manifest = {
    kind: prebuilt ? 'paired-prebuilt-v2' : 'paired-source-v1',
    ...(prebuilt ? { platform } : {}),
    repositories: { [backend]: backendSha, [web]: webSha },
    files: Object.create(null),
  };
  async function add(name, path, bytes, executable = false) {
    const relative = name + '/' + path;
    const destination = join(tree, relative);
    await mkdir(dirname(destination), { recursive: true });
    await writeFile(destination, bytes, { flag: 'wx', mode: executable ? 0o755 : 0o644 });
    manifest.files[relative] = digest(bytes);
  }
  try {
    for (const [name, sha] of Object.entries(manifest.repositories)) {
      const cwd = join(workspace, name);
      const git = (args, input) =>
        execFileSync('git', args, {
          cwd,
          input,
          maxBuffer: 256 * 1024 * 1024,
          windowsHide: true,
        });
      if (!/^[a-f0-9]{40}$/.test(sha) || git(['rev-parse', 'HEAD']).toString().trim() !== sha)
        throw new Error('Expected full checkout SHA for ' + name);
      if (git(['status', '--porcelain', '--untracked-files=no']).length)
        throw new Error('Tracked changes in ' + name);
      const entries = git(['ls-tree', '-rz', sha])
        .toString()
        .split('\0')
        .filter(Boolean)
        .map((line) => {
          const [metadata, path] = line.split('\t');
          const [mode, type, oid] = metadata.split(' ');
          if (type !== 'blob' || !/^100(644|755)$/.test(mode) || line.split('\t').length !== 2)
            throw new Error('Refuse link, submodule or ambiguous path');
          return { mode, oid, path };
        })
        .filter(({ path }) => exportable(path));
      const blobs = git(['cat-file', '--batch'], entries.map(({ oid }) => oid + '\n').join(''));
      let offset = 0;
      for (const { mode, oid, path } of entries) {
        const end = blobs.indexOf(10, offset);
        const [id, type, length] = blobs.toString('ascii', offset, end).split(' ');
        if (end < 0 || oid !== id || type !== 'blob' || !/^\d+$/.test(length))
          throw new Error('Invalid Git object');
        const bytes = blobs.subarray(end + 1, end + 1 + Number(length));
        if (bytes.length !== Number(length)) throw new Error('Incomplete Git object');
        offset = end + 2 + bytes.length;
        await add(name, path, bytes, mode === '100755' || path.endsWith('.sh'));
      }
      if (!prebuilt) continue;
      for (const [from, entry] of builds[name]) {
        let current = cwd;
        for (const segment of from.split('/')) {
          current = join(current, segment);
          if (!(await lstat(current)).isDirectory()) throw new Error('Unexpected build directory');
        }
        async function visit(prefix) {
          const files = await readdir(join(current, prefix), { withFileTypes: true });
          for (const file of files.sort((a, b) => a.name.localeCompare(b.name))) {
            const path = prefix + file.name;
            if (!exportable(path) || file.name.startsWith('.'))
              throw new Error('Unexpected build input: ' + path);
            if (file.isDirectory()) await visit(path + '/');
            else if (!file.isFile()) throw new Error('Refuse linked build input: ' + path);
            else if (!path.endsWith('.map'))
              await add(name, from + '/' + path, await readFile(join(current, path)));
          }
        }
        await visit('');
        if (!manifest.files[name + '/' + from + '/' + entry])
          throw new Error('Missing build entry ' + from);
      }
    }
    await writeFile(join(tree, 'release-manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
    const archive = join(scratch, 'release.tar.gz');
    // Re-running the Linux workflow for the same prebuilt bytes must not require
    // a new approval just because filesystem timestamps or runner UIDs changed.
    const normalized =
      process.platform === 'linux'
        ? ['--sort=name', '--mtime=@0', '--owner=0', '--group=0', '--numeric-owner', '--mode=go-w']
        : [];
    execFileSync('tar', [
      ...normalized,
      '-czf',
      archive,
      '-C',
      tree,
      backend,
      web,
      'release-manifest.json',
    ]);
    await copyFile(archive, output, constants.COPYFILE_EXCL);
    return { sha256: digest(await readFile(archive)), files: Object.keys(manifest.files).length };
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

if (isEntrypoint(import.meta)) {
  const { values } = parseArgs({
    options: {
      'backend-sha': { type: 'string' },
      'web-sha': { type: 'string' },
      output: { type: 'string' },
      prebuilt: { type: 'boolean' },
      platform: { type: 'string' },
    },
  });
  const result = await exportRelease(
    resolve(dirname(fileURLToPath(import.meta.url)), '../..'),
    values.output ?? '',
    {
      backendSha: values['backend-sha'],
      webSha: values['web-sha'],
      prebuilt: values.prebuilt,
      platform: values.platform,
    },
  );
  console.log(JSON.stringify(result));
}
