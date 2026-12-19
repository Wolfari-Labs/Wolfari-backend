// Deliberately separate from release-ops. Only a newly created, process-owned
// Linux fixture can obtain the write capability. No path or value from argv.
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  closeSync,
  constants,
  fstatSync,
  fsyncSync,
  lstatSync,
  mkdtempSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { isEntrypoint } from './cli-entrypoint.mjs';
import { root } from './config.mjs';
import { localFile } from './env-audit.mjs';
import { parseAssignments } from './env-host.mjs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
function workerSettings(config) {
  const worker = require('../apps/automation-service/dist/price-watch/price-watch-settings.js');
  return worker.workerSettings(config);
}

const rule = Object.freeze({
  profile: 'dev',
  service: 'automation-service',
  key: 'PRICE_WATCH_WORKER_BATCH_SIZE',
});
const sample =
  '# Cấu hình thử\nNODE_ENV=development\nPRICE_WATCH_WORKER_BATCH_SIZE = "5"  # batch\n';

function guard(ok) {
  if (!ok) throw new Error('SYNC_REFUSED');
}

function validate(text) {
  const { values, duplicates } = parseAssignments(text);
  guard(
    !duplicates.size && values.NODE_ENV === 'development' && !values.WOLFARI_DEPLOYMENT_PROFILE,
  );
  workerSettings({ get: (key) => values[key] });
  return values;
}

function proposal(text, selection) {
  guard(
    Object.keys(selection).length === 3 &&
      Object.keys(rule).every((key) => rule[key] === selection[key]),
  );
  const target = workerSettings({ get: () => undefined }).batchSize;
  const before = validate(text);
  guard(Object.hasOwn(before, rule.key));
  const line =
    /^([ \t]*(?:export[ \t]+)?PRICE_WATCH_WORKER_BATCH_SIZE[ \t]*=[ \t]*)(["']?)([0-9]+)\2([ \t]*(?:#[^\r\n]*)?)(?=\r?$)/gm;
  const matches = [...text.matchAll(line)];
  guard(matches.length === 1 && matches[0][3] === before[rule.key]);
  const next = text.replace(
    line,
    (_all, prefix, quote, _old, tail) => prefix + quote + target + quote + tail,
  );
  const after = validate(next);
  guard(
    after[rule.key] === String(target) &&
      Object.keys(before).length === Object.keys(after).length &&
      Object.keys(before).every((k) => k === rule.key || before[k] === after[k]),
  );
  return next;
}

export function preview(text, selection = rule) {
  return {
    ...rule,
    source: 'workerSettings.default',
    action: proposal(text, selection) === text ? 'UNCHANGED' : 'UPDATE',
  };
}

function attributes(fd) {
  // Node has no getxattr API. Refuse extended ACLs rather than dropping them on rename.
  execFileSync(
    '/usr/bin/python3',
    [
      '-I',
      '-S',
      '-c',
      'import os,sys; sys.exit(any(k.startswith("system.posix_acl_") for k in os.listxattr(3)))',
    ],
    { env: {}, cwd: '/', timeout: 3000, stdio: ['ignore', 'ignore', 'ignore', fd] },
  );
}

function same(a, b) {
  return (
    a.dev === b.dev &&
    a.ino === b.ino &&
    a.ctimeNs === b.ctimeNs &&
    a.mtimeNs === b.mtimeNs &&
    a.size === b.size
  );
}

function privateFile(info, directory) {
  guard(
    info.isFile() &&
      info.nlink === 1n &&
      info.dev === directory.dev &&
      info.uid === directory.uid &&
      info.gid === directory.gid &&
      (info.mode & 0o7777n) === 0o600n,
  );
}

const flags = constants.O_NOFOLLOW | constants.O_NONBLOCK;
const stat = (fd) => fstatSync(fd, { bigint: true });

// The only write entry point creates a fresh directory and a synthetic file.
// Keep the directory pinned, even during confirmation. Only fixed basenames
// below this fd are used for writes, renames and lock removal.
export function fixtureSession(text = sample) {
  guard(process.platform === 'linux');
  const tmp = lstatSync('/tmp');
  guard(tmp.isDirectory() && tmp.uid === 0 && (tmp.mode & 0o1000) !== 0);
  const path = mkdtempSync('/tmp/wolfari-env-');
  const dir = openSync(path, constants.O_DIRECTORY | flags);
  const directory = stat(dir);
  const file = (name) => '/proc/self/fd/' + dir + '/' + name;
  function trusted() {
    const now = lstatSync(path, { bigint: true });
    guard(
      now.isDirectory() &&
        now.dev === directory.dev &&
        now.ino === directory.ino &&
        now.uid === BigInt(process.getuid()) &&
        now.gid === BigInt(process.getgid()) &&
        (now.mode & 0o7777n) === 0o700n,
    );
    attributes(dir);
  }
  function create(name, contents) {
    trusted();
    const fd = openSync(
      file(name),
      flags | constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY,
      0o600,
    );
    try {
      privateFile(stat(fd), directory);
      attributes(fd);
      writeFileSync(fd, contents);
      fsyncSync(fd);
      return stat(fd);
    } finally {
      closeSync(fd);
    }
  }
  function current(name = 'automation.fixture') {
    trusted();
    const fd = openSync(file(name), flags | constants.O_RDONLY);
    try {
      const info = stat(fd);
      privateFile(info, directory);
      guard(info.size <= 262144n);
      attributes(fd);
      const data = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(
        readFileSync(fd),
      );
      guard(same(info, stat(fd)));
      return { info, data };
    } finally {
      closeSync(fd);
    }
  }
  try {
    create('automation.fixture', text);
  } catch (error) {
    closeSync(dir);
    throw error;
  }
  let pending;
  function plan() {
    const original = current();
    const report = preview(original.data);
    pending = { original, id: randomUUID() };
    return { ...report, id: pending.id };
  }
  function apply(id, verify = () => {}) {
    guard(pending && pending.id === id);
    const { original } = pending;
    pending = undefined;
    const lock = create('write.lock', '');
    try {
      const unchanged = () => {
        const now = current();
        guard(
          same(original.info, now.info) &&
            original.data === now.data &&
            same(lock, current('write.lock').info),
        );
      };
      unchanged();
      const next = proposal(original.data, rule);
      if (next === original.data) return 'UNCHANGED';
      const backup = create('recovery.fixture', original.data);
      const staged = create('pending.fixture', next);
      fsyncSync(dir);
      const check = current('pending.fixture');
      guard(same(staged, check.info) && check.data === next);
      validate(check.data);
      unchanged();
      renameSync(file('pending.fixture'), file('automation.fixture'));
      try {
        fsyncSync(dir);
        const installed = current();
        guard(installed.info.ino === staged.ino && installed.data === next);
        validate(installed.data);
        verify();
        return 'APPLIED';
      } catch {
        const saved = current('recovery.fixture');
        guard(
          same(backup, saved.info) &&
            saved.data === original.data &&
            current().info.ino === staged.ino,
        );
        renameSync(file('recovery.fixture'), file('automation.fixture'));
        fsyncSync(dir);
        guard(current().data === original.data);
        validate(original.data);
        throw new Error('RESTORED');
      }
    } finally {
      guard(same(current('write.lock').info, lock));
      unlinkSync(file('write.lock'));
      fsyncSync(dir);
    }
  }
  return { path, plan, apply, close: () => closeSync(dir) };
}

const help = [
  'node scripts/env-sync.mjs [--dev] [--json]    dry-run only, default synthetic input',
  'node scripts/env-sync.mjs --apply            Linux interactive disposable fixture only',
  'Only dev / automation-service / PRICE_WATCH_WORKER_BATCH_SIZE, from workerSettings default.',
  '0 success, 1 refused/failed, 2 usage. No real file writes, reloads or restarts.',
].join('\n');

if (isEntrypoint(import.meta)) {
  const args = process.argv.slice(2);
  const json = args.at(-1) === '--json';
  if (json) args.pop();
  const show = (result) =>
    console.log(json ? JSON.stringify(result) : Object.values(result).join(' '));
  try {
    if (args.length === 1 && args[0] === '--help') console.log(help);
    else if (!args.length || (args.length === 1 && args[0] === '--dev')) {
      const text = args.length ? localFile(join(root, 'apps', rule.service, '.env')) : sample;
      show({ status: 'DRY_RUN', scope: args.length ? 'local' : 'fixture', ...preview(text) });
    } else if (!json && args.length === 1 && args[0] === '--apply') {
      guard(process.stdin.isTTY && process.stdout.isTTY);
      const session = fixtureSession();
      const tty = createInterface({ input: process.stdin, output: process.stdout });
      try {
        const plan = session.plan();
        show({ status: 'FIXTURE_ONLY', ...plan });
        const answer = await tty.question(
          'Type APPLY followed by a space and the displayed plan ID: ',
        );
        guard(answer === 'APPLY ' + plan.id);
        console.log(session.apply(plan.id), session.path);
      } finally {
        tty.close();
        session.close();
      }
    } else {
      show({ status: 'USAGE' });
      process.exitCode = 2;
    }
  } catch (error) {
    show({ status: error.message === 'RESTORED' ? 'RESTORED' : 'REFUSED' });
    process.exitCode = 1;
  }
}
