// Diagnostics for the separately installed, root-owned operator bundle.
// Only predeclared paths, service names and aggregate counters can cross the SSH boundary.
import { createHash } from 'node:crypto';
import { parseEnv } from 'node:util';
import { apps, appNames, services } from './config.mjs';

const releases = '/srv/wolfari/releases';
const backups = '/var/backups/wolfari';
const backupEnv = '/etc/wolfari-backup.env';
const digest = /^[0-9a-f]{64}$/;
const pair = /^[0-9a-f]{12}-[0-9a-f]{12}$/;
const issue = (check, code = 'UNAVAILABLE') => ({ check, ok: false, code });
const ready = (check, code = 'OK') => ({ check, ok: true, code });
const count = (value) => Number.isSafeInteger(value) && value >= 0;

export async function trusted(io, path, directory = false) {
  const meta = await io.lstat(path);
  if (!(directory ? meta.isDirectory() : meta.isFile()) || meta.uid !== 0 || meta.mode & 0o6022)
    throw new Error('UNTRUSTED_PATH');
  return meta;
}

async function boundedRead(io, path, limit) {
  if ((await trusted(io, path)).size > limit) throw new Error('FILE_SIZE');
  return io.read(path);
}

async function systemState(io, suffix) {
  const data = await io.run('/usr/bin/systemctl', [
    'show',
    '--no-pager',
    '--property=LoadState,UnitFileState,ActiveState,Result',
    'wolfari-backup.' + suffix,
  ]);
  return Object.fromEntries(data.split('\n').map((line) => line.split('=')));
}

async function backupPolicy(io) {
  const path = '/etc/wolfari-backup.policy';
  await trusted(io, '/etc', true);
  let meta;
  try {
    meta = await trusted(io, path);
  } catch (error) {
    // Only an absent policy preserves the original scheduled behavior.
    if (error.code === 'ENOENT') return 'SCHEDULED';
    throw error;
  }
  if ((meta.mode & 0o7777) !== 0o600 || meta.gid !== 0 || meta.nlink !== 1 || meta.size > 10)
    return 'INVALID';
  const value = await io.read(path);
  if (value === 'MANUAL\n') return 'MANUAL';
  return value === 'SCHEDULED\n' ? 'SCHEDULED' : 'INVALID';
}

async function setup(io, policy) {
  const facts = { policy, serviceReady: false, timerEnabled: false };
  const report = (code) => ({ check: 'backup-setup', ok: code === 'OK', code, ...facts });
  try {
    if (policy === 'INVALID') return report('UNSAFE');
    const [service, timer] = await Promise.all([
      systemState(io, 'service'),
      systemState(io, 'timer'),
    ]);
    facts.timerEnabled =
      timer.LoadState === 'loaded' &&
      timer.ActiveState === 'active' &&
      timer.UnitFileState === 'enabled';
    if (service.LoadState === 'not-found') return report('DISABLED');
    if (service.LoadState !== 'loaded') return report('UNAVAILABLE');
    if (service.ActiveState === 'failed' || service.Result !== 'success') return report('FAILED');
    if (service.ActiveState !== 'inactive') return report('BUSY');
    const env = await trusted(io, backupEnv);
    const dir = await trusted(io, backups, true);
    if (
      (env.mode & 0o7777) !== 0o600 ||
      env.nlink !== 1 ||
      env.gid !== 0 ||
      env.size > 4096 ||
      (dir.mode & 0o7777) !== 0o700 ||
      dir.gid !== 0
    )
      return report('UNSAFE');
    const lines = (await io.read(backupEnv))
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith('#'));
    // Match the dispatcher's single-recipient syntax, without testing possession of a recovery key.
    if (
      lines.length !== 1 ||
      !/^AGE_RECIPIENT=age1[023456789acdefghjklmnpqrstuvwxyz]{58}$/.test(lines[0])
    )
      return report('UNSAFE');
    facts.serviceReady = true;
    if (policy === 'MANUAL') {
      if (
        timer.ActiveState === 'active' ||
        ['enabled', 'enabled-runtime'].includes(timer.UnitFileState)
      )
        return report('MISMATCH');
      if (timer.ActiveState === 'failed' || (timer.Result && timer.Result !== 'success'))
        return report('FAILED');
      const stopped =
        timer.ActiveState === 'inactive' &&
        ((timer.LoadState === 'loaded' && timer.UnitFileState === 'disabled') ||
          timer.LoadState === 'masked');
      return report(stopped || timer.LoadState === 'not-found' ? 'OK' : 'UNAVAILABLE');
    }
    return report(facts.timerEnabled ? 'OK' : 'DISABLED');
  } catch {
    return report('UNAVAILABLE');
  }
}

async function snapshot(io, policy) {
  const report = (code, details = {}) => ({
    check: 'backup-local',
    ok: code === 'OK',
    code,
    confirmedOffsite: false,
    restoreVerified: false,
    ...details,
  });
  try {
    const dir = await trusted(io, backups, true);
    if ((dir.mode & 0o7777) !== 0o700 || dir.gid !== 0) return report('UNAVAILABLE');
    const names = await io.readdir(backups);
    if (names.some((name) => name.endsWith('.age.partial'))) return report('INCOMPLETE');
    const latest = names
      .filter((name) => /^\d{8}T\d{6}Z\.age$/.test(name))
      .sort()
      .at(-1);
    if (!latest) return report('MISSING');
    const file = await trusted(io, backups + '/' + latest);
    if (file.nlink !== 1 || file.gid !== 0 || (file.mode & 0o7777) !== 0o600 || !file.size)
      return report('INCOMPLETE');
    // Use the earlier time to avoid making a copied file look newly created.
    const started = Date.parse(
      latest.replace(/^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z\.age$/, '$1-$2-$3T$4:$5:$6Z'),
    );
    const now = io.now();
    if (
      !Number.isFinite(started) ||
      started > now ||
      !Number.isFinite(file.mtimeMs) ||
      file.mtimeMs > now
    )
      return report('UNAVAILABLE');
    const ageHours = Math.floor((now - Math.min(started, file.mtimeMs)) / 3600000);
    return report(policy !== 'MANUAL' && ageHours >= 36 ? 'STALE' : 'OK', { ageHours });
  } catch (error) {
    return report(error.code === 'ENOENT' ? 'MISSING' : 'UNAVAILABLE');
  }
}

export async function backupStatus(io) {
  try {
    for (const dir of ['/var', '/var/backups']) await trusted(io, dir, true);
    const policy = await backupPolicy(io).catch(() => 'INVALID');
    return await Promise.all([setup(io, policy), snapshot(io, policy)]);
  } catch {
    return [
      { ...issue('backup-setup'), serviceReady: false, timerEnabled: false },
      { ...issue('backup-local'), confirmedOffsite: false, restoreVerified: false },
    ];
  }
}

const flags = {
  trip: ['TRIP_MEMBERSHIP_LIFECYCLE_ENABLED', 'TRIP_OUTBOX_ENABLED'],
  travel: ['DSS_CAPABILITIES_ENABLED'],
  finance: ['FINANCE_OUTBOX_ENABLED'],
  automation: [
    'AUTOMATION_DRESSCODE_NOTIFICATION_ENABLED',
    'AUTOMATION_FINANCE_NOTIFICATION_ENABLED',
    'REMINDER_WORKER_ENABLED',
    'PRICE_WATCH_WORKER_ENABLED',
    'PUSH_DELIVERY_ENABLED',
  ],
};

async function appSettings(io, service) {
  return parseEnv(
    await boundedRead(io, '/etc/wolfari/apps/' + appNames[service] + '/.env', 1024 * 1024),
  );
}

async function webDss(io, release, files) {
  const root = 'Wolfari-web-new/dist/';
  for (const dir of ['Wolfari-web-new', 'Wolfari-web-new/dist', 'Wolfari-web-new/dist/assets'])
    await trusted(io, release + '/' + dir, true);
  async function contents(path, limit) {
    const data = await boundedRead(io, release + '/' + root + path, limit);
    if (createHash('sha256').update(data).digest('hex') !== files[root + path]) throw new Error();
    return data;
  }
  const html = await contents('index.html', 1024 * 1024);
  const entry = html.match(/src="\/(assets\/[A-Za-z0-9_.-]+\.js)"/)?.[1];
  if (!entry) throw new Error();
  const js = await contents(entry, 8 * 1024 * 1024);
  return ['OPTIMIZE', 'VALIDATE'].map((key) => {
    const name = 'VITE_TRAVEL_DSS_' + key;
    // Vite also emits backtick literals. Match only a complete static property,
    // never an expression or a reference to the flag elsewhere in the bundle.
    const literal = new RegExp(
      '(?:^|[,{])\\s*(["\\x27]?)' + name + '\\1\\s*:\\s*(["\\x27\\x60])(true|false)\\2(?=\\s*[,}])',
      'g',
    );
    const matches = [...js.matchAll(literal)];
    if (matches.length !== 1) throw new Error();
    return [name, matches[0][3] === 'true'];
  });
}

export async function features(io, active) {
  const rows = [];
  for (const [service, keys] of Object.entries(flags)) {
    const settings = await appSettings(io, service).catch(() => ({}));
    if (service === 'finance') {
      for (const key of ['PAYOS_MODE', 'MOMO_CHECKOUT_MODE', 'MOMO_SANDBOX_MODE']) {
        const value = settings[key];
        rows.push(
          value === 'disabled'
            ? ready(key, 'DISABLED')
            : key === 'PAYOS_MODE' && value === 'live'
              ? ready(key, 'ENABLED')
              : issue(key),
        );
      }
    }
    for (const key of keys) {
      const value = settings[key];
      rows.push(
        value === 'true'
          ? ready(key, 'ENABLED')
          : value === 'false'
            ? ready(key, 'DISABLED')
            : issue(key),
      );
    }
  }
  try {
    const finance = rows.find((r) => r.check === 'FINANCE_OUTBOX_ENABLED');
    const receiver = rows.find((r) => r.check === 'AUTOMATION_FINANCE_NOTIFICATION_ENABLED');
    if (finance.ok && receiver.ok && finance.code !== receiver.code)
      Object.assign(receiver, issue(receiver.check, 'MISMATCH'));
    const backend = rows.find((r) => r.check === 'DSS_CAPABILITIES_ENABLED');
    for (const [key, enabled] of await webDss(io, active.summary.release, active.files)) {
      rows.push(
        !backend.ok
          ? issue(key)
          : enabled && backend.code === 'DISABLED'
            ? issue(key, 'MISMATCH')
            : ready(key, enabled ? 'ENABLED' : 'DISABLED'),
      );
    }
  } catch {
    rows.push(issue('VITE_TRAVEL_DSS_OPTIMIZE'), issue('VITE_TRAVEL_DSS_VALIDATE'));
  }
  return rows;
}

export async function outbox(io, service) {
  const check = service + '-outbox';
  try {
    const settings = await appSettings(io, service);
    const port = settings[apps.find((a) => a.service === service).portKey];
    if (!/^\d{4,5}$/.test(port) || +port < 1024 || +port > 65535) return issue(check);
    const data = await io.dependencies(port);
    const flag = settings[service.toUpperCase() + '_OUTBOX_ENABLED'];
    const enabled = flag === 'true';
    if (
      !['true', 'false'].includes(flag) ||
      !['up', 'down'].includes(data.broker) ||
      !data.outbox ||
      typeof data.outbox !== 'object' ||
      Array.isArray(data.outbox) ||
      Object.keys(data.outbox).some((key) => !['pending', 'failed'].includes(key)) ||
      (service === 'finance' &&
        (data.enabled !== enabled || !count(data.outbox.pending) || !count(data.outbox.failed)))
    )
      return issue(check);
    const { pending = 0, failed = 0 } = data.outbox;
    if (!count(pending) || !count(failed)) return issue(check);
    const state =
      failed || (enabled && data.broker === 'down')
        ? issue(check, 'FAILED')
        : pending
          ? issue(check, 'PENDING')
          : ready(check, enabled ? 'OK' : 'DISABLED');
    return { ...state, broker: data.broker, enabled, pending, failed };
  } catch {
    return issue(check);
  }
}

// Only schema history is compared. Even a match is never authorization to switch or restore.
function inventory(files) {
  return services.map((service) => {
    const prefix = 'Wolfari-backend/apps/' + appNames[service] + '/migrations/';
    const rows = Object.keys(files)
      .filter((path) => path.startsWith(prefix) && path.endsWith('.sql'))
      .sort();
    if (
      !rows.length ||
      rows.some(
        (path, i) =>
          path !== prefix + 'V' + String(i + 1).padStart(3, '0') + '.sql' ||
          !digest.test(files[path]),
      )
    )
      throw new Error();
    return rows.map((path) => path.slice(prefix.length, -4) + '|' + files[path]);
  });
}

export async function migrations(io, active) {
  const expected = inventory(active.files);
  return Promise.all(
    services.map(async (service, i) => {
      const check = 'migrations-' + service;
      try {
        const history = await io.run(
          '/usr/bin/docker',
          [
            'exec',
            'wolfari-production-postgres-1',
            'psql',
            '-X',
            '-qAt',
            '-v',
            'ON_ERROR_STOP=1',
            '-U',
            service + '_app',
            '-d',
            service + '_db',
            '-c',
            "BEGIN READ ONLY; SET LOCAL statement_timeout='3s'; SELECT version,sha256 FROM public.schema_migrations ORDER BY version; ROLLBACK;",
          ],
          5000,
        );
        const lines = history ? history.split('\n') : [];
        if (lines.some((line) => !/^V\d{3}\|[a-f0-9]{64}$/.test(line))) return issue(check);
        const state = lines.some((line, n) => line !== expected[i][n])
          ? issue(check, 'DRIFT')
          : lines.length < expected[i].length
            ? issue(check, 'PENDING')
            : ready(check);
        return { ...state, applied: lines.length, expected: expected[i].length };
      } catch {
        return issue(check);
      }
    }),
  );
}

export async function releaseList(io, active, rollback) {
  const names = (await io.readdir(releases)).filter((name) => pair.test(name)).sort();
  if (names.length > 128 || !names.includes(active.summary.release.slice(releases.length + 1)))
    throw new Error();
  const expected = JSON.stringify(inventory(active.files));
  const rows = [];
  for (const name of names) {
    const path = releases + '/' + name;
    try {
      await trusted(io, path, true);
      const manifest = JSON.parse(
        await boundedRead(io, path + '/release-manifest.json', 16 * 1024 * 1024),
      );
      const receipt = (await boundedRead(io, path + '/.prepared', 65)).trim();
      const backend = manifest.repositories?.['Wolfari-backend'];
      const web = manifest.repositories?.['Wolfari-web-new'];
      if (
        manifest.kind !== 'paired-prebuilt-v2' ||
        manifest.platform !== 'linux/amd64' ||
        !digest.test(receipt) ||
        ![backend, web].every((sha) => typeof sha === 'string' && /^[a-f0-9]{40}$/.test(sha)) ||
        name !== backend.slice(0, 12) + '-' + web.slice(0, 12)
      )
        throw new Error();
      const same = expected === JSON.stringify(inventory(manifest.files));
      const current = path === active.summary.release;
      if (current && (!same || active.summary.prepared !== receipt)) throw new Error();
      rows.push(ready(name, current ? 'CURRENT' : same ? 'SAME_SCHEMA' : 'DIFFERENT_SCHEMA'));
    } catch {
      rows.push(issue(name));
    }
  }
  if (rollback) {
    const live = await migrations(io, active);
    const checked = live.every((r) => r.ok) && rows.every((r) => r.ok);
    rows.push(
      !checked
        ? issue('rollback')
        : rows.some((r) => r.code === 'SAME_SCHEMA')
          ? ready('rollback', 'REVIEW_REQUIRED')
          : issue('rollback', 'BLOCKED'),
    );
  }
  return rows;
}
