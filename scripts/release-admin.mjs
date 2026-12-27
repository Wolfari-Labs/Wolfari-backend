// SSH transport. The read-only allowlist never accepts a maintenance action.
import { spawnSync } from 'node:child_process';
import { lstatSync, readFileSync } from 'node:fs';
import { isAbsolute, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { requireCheck as check } from './release-candidate.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const commands = [
  'version --json',
  'health --json',
  'status --json',
  'readiness --json',
  'features --json',
  'backup status --json',
  'releases --json',
  'migrations --json',
  'rollback plan --json',
  'doctor',
  'errors',
  ...[
    'gateway',
    'identity',
    'trip',
    'travel',
    'finance',
    'automation',
    'export',
    'api-gateway',
    'identity-service',
    'trip-workspace-service',
    'travel-intelligence-service',
    'finance-service',
    'automation-service',
    'export-worker',
  ].map((name) => 'logs ' + name),
];

export function opsCommand(args) {
  check(
    Array.isArray(args) && args.every((x) => typeof x === 'string' && /^[a-z0-9-]+$/.test(x)),
    'Invalid read-only operation',
  );
  const command = args.join(' ');
  check(
    commands.includes(command) ||
      /^version --expect-digest [a-f0-9]{64} --json$/.test(command) ||
      (args[0] === 'logs' &&
        commands.includes(args.slice(0, 2).join(' ')) &&
        /^(?: --since (?:15m|1h|24h))?(?: --level (?:info|warn|error|fatal))?$/.test(
          ' ' + args.slice(2).join(' '),
        )),
    'Invalid read-only operation',
  );
  return 'sudo -n /usr/local/sbin/wolfari-ops ' + command;
}

function ssh(command, input, timeout) {
  const target = process.env.WOLFARI_ADMIN_TARGET;
  const key = process.env.WOLFARI_ADMIN_KEY;
  check(
    /^[a-z_][a-z0-9_-]*@[a-zA-Z0-9][a-zA-Z0-9.-]*$/.test(target || '') && isAbsolute(key || ''),
    'Set WOLFARI_ADMIN_TARGET and WOLFARI_ADMIN_KEY outside Git.',
  );
  // Only inspect metadata. Never follow a replacement link or open a private key here.
  check(
    key === resolve(key) &&
      (process.platform !== 'win32' ||
        (/^[a-z]:\\/i.test(key) && !/[~:"*?<>\r\n]|[. ](?:\\|$)/.test(key.slice(2)))),
    'Use a canonical local administrator key reference.',
  );
  const parents = [];
  for (let p = dirname(key); ; p = dirname(p)) {
    parents.unshift(p);
    if (dirname(p) === p) break;
  }
  for (const parent of parents)
    check(lstatSync(parent).isDirectory(), 'Linked administrator key directory.');
  const file = lstatSync(key, { throwIfNoEntry: false });
  check(file?.isFile() && file.nlink === 1, 'Administrator key reference unavailable or linked.');
  const result = spawnSync(
    'ssh',
    [
      '-T',
      '-F',
      'none',
      '-o',
      'BatchMode=yes',
      '-o',
      'IdentitiesOnly=yes',
      '-o',
      'StrictHostKeyChecking=yes',
      '-o',
      'UpdateHostKeys=no',
      '-o',
      'ConnectTimeout=10',
      '-i',
      key,
      target,
      command,
    ],
    { cwd: root, input, timeout, windowsHide: true, encoding: 'utf8', maxBuffer: 512 * 1024 },
  );
  check(
    !result.error && [0, 1, 2].includes(result.status),
    'Administrator SSH unavailable. Check host pin, connection, key and timeout.',
  );
  return { status: result.status, stdout: result.stdout?.trim() || '' };
}

export function readOps(args) {
  return ssh(opsCommand(args), '', args[0] === 'readiness' ? 180_000 : 35_000);
}

// Only the separately reviewed, pinned program can start the existing maintenance unit.
export function requestBackup(digest) {
  check(/^[a-f0-9]{64}$/.test(digest) && typeof digest === 'string', 'Invalid backup release.');
  const program = readFileSync(new URL('../deployment/request-backup.py', import.meta.url), 'utf8');
  return ssh('sudo -n python3 -I - ' + digest, program, 35_000);
}

export function releaseWindow(args, input) {
  check(
    Array.isArray(args) &&
      args.length === 8 &&
      ['open', 'open-v026', 'open-65', 'open-66', 'open-67', 'plan', 'close', 'audit'].includes(args[0]) &&
      args
        .slice(1)
        .every(
          (v, i) =>
            typeof v === 'string' &&
            /^[a-f0-9]+$/.test(v) &&
            v.length === [40, 40, 64, 64, 32, 64, 64][i],
        ),
    'Invalid journal fields',
  );
  return ssh('sudo -n python3 -I - ' + args.join(' '), input, 115_000);
}
