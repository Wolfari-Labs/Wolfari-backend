// Also sent to node --input-type=module on the trusted host. Built-ins only.
// Never serialize parser input, exception text, filenames or a value-derived identifier.
import { createHash as hashEnv } from 'node:crypto';
import {
  constants as envFlags,
  lstatSync,
  openSync,
  closeSync,
  fstatSync,
  readFileSync,
} from 'node:fs';
import { isAbsolute, join, parse, resolve, sep } from 'node:path';
import { parseEnv } from 'node:util';

export function parseAssignments(text) {
  const values = parseEnv(text);
  const seen = new Set(),
    duplicates = new Set();
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    let record = lines[i];
    if (/^\s*(?:#|$)/.test(record)) continue;
    const head = /^\s*(?:export[ \t]+)?([A-Za-z_]\w*)[ \t]*=[ \t]*/.exec(record);
    if (!head) throw new Error('INVALID_ASSIGNMENT');
    const key = head[1],
      start = head[0].length;
    const quote = record[start];
    if (["'", '"', '\x60'].includes(quote)) {
      while (!record.includes(quote, start + 1)) {
        if (++i >= lines.length) throw new Error('INVALID_QUOTE');
        record += '\n' + lines[i];
      }
      if (!/^\s*(?:#.*)?$/.test(record.slice(record.indexOf(quote, start + 1) + 1)))
        throw new Error('INVALID_QUOTE');
    }
    if (!Object.hasOwn(values, key)) throw new Error('INVALID_ASSIGNMENT');
    if (seen.has(key)) duplicates.add(key);
    seen.add(key);
  }
  if (seen.size !== Object.keys(values).length) throw new Error('INVALID_ASSIGNMENT');
  return { values, duplicates };
}

export function readConfigFile(file, versions = undefined) {
  if (!isAbsolute(file) || file !== resolve(file)) throw new Error('INVALID_PATH');
  const deployed = file.startsWith('/etc/wolfari/');
  const base = parse(file).root;
  let current = base;
  const parts = file.slice(base.length).split(sep);
  for (const part of parts.slice(0, -1)) {
    current = join(current, part);
    const parent = lstatSync(current);
    if (
      !parent.isDirectory() ||
      parent.isSymbolicLink() ||
      (deployed && (parent.uid !== 0 || parent.mode & 0o6022))
    )
      throw new Error('UNSAFE_DIRECTORY');
  }
  const before = lstatSync(file);
  if (
    !before.isFile() ||
    before.nlink !== 1 ||
    before.size > 256 * 1024 ||
    (deployed &&
      (before.uid !== 0 || before.mode & (file === '/etc/wolfari/.env' ? 0o7177 : 0o7137)))
  )
    throw new Error('UNSAFE_FILE');
  versions?.set(file, lstatSync(file, { bigint: true }));
  const fd = openSync(
    file,
    envFlags.O_RDONLY | (envFlags.O_NOFOLLOW ?? 0) | (envFlags.O_NONBLOCK ?? 0),
  );
  try {
    const info = fstatSync(fd);
    if (info.dev !== before.dev || info.ino !== before.ino || info.nlink !== 1 || !info.isFile())
      throw new Error('REPLACED_FILE');
    const bytes = readFileSync(fd);
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } finally {
    closeSync(fd);
  }
}

// Discover the keys actually forwarded by config.mjs, including generated settings
// absent from examples. No process environment or user values enter this query.
export function forwardedKeys(app, appEnvironment) {
  const names = new Set();
  appEnvironment(
    app,
    new Proxy(
      {},
      {
        get(_target, key) {
          names.add(key);
          return undefined;
        },
      },
    ),
    {},
  );
  return names;
}

export function legacySmtp(values) {
  return /^(?:smtp-relay\.brevo\.com|smtp-relay\.sendinblue\.com)$/i.test(values.SMTP_HOST || '');
}

export async function auditHost({
  directory,
  checkTrial,
  clientFingerprint,
  origin,
  apps,
  appEnvironment,
}) {
  const issues = [];
  const problem = (service, key, status) => issues.push({ service, key, status });
  const result = (status) => ({ status, issues });
  if (!/^[a-f0-9]{64}$/.test(clientFingerprint ?? '') || !origin || apps?.length !== 7)
    return result('UNKNOWN');
  const files = new Map();
  const versions = new Map();
  const read = (file) => readConfigFile(file, versions);
  let service = 'instance';
  try {
    const marker = JSON.parse(read(join(directory, 'trial-instance.json')));
    if (marker.profile !== 'single-host-production' || marker.origin !== origin)
      problem(service, 'WOLFARI_DEPLOYMENT_PROFILE', 'invalid');
    for (const app of [null, ...apps]) {
      service = app?.name ?? 'infra';
      const file = app ? join(directory, 'apps', service, '.env') : join(directory, '.env');
      const { values, duplicates } = parseAssignments(read(file));
      files.set(service, values);
      const keys = app && forwardedKeys(app, appEnvironment);
      for (const key of duplicates) problem(service, keys?.has(key) ? key : 'SETTING', 'duplicate');
      if (keys && Object.keys(values).some((k) => !keys.has(k)))
        problem(service, 'SETTING', 'unknown');
      if (app?.name === 'automation-service' && legacySmtp(values))
        problem(service, 'SMTP_HOST', 'deprecated');
    }
    service = 'instance';
    const configs = await checkTrial(directory);
    if (configs.size !== apps.length) return result('UNKNOWN');
    for (const [file, before] of versions) {
      const now = lstatSync(file, { bigint: true });
      if (
        now.dev !== before.dev ||
        now.ino !== before.ino ||
        now.ctimeNs !== before.ctimeNs ||
        now.mtimeNs !== before.mtimeNs ||
        now.size !== before.size ||
        now.nlink !== 1n
      )
        return result('UNKNOWN');
    }
    for (const app of apps) {
      const values = configs.get(app.name);
      const parsed = files.get(app.name);
      if (
        !values ||
        Object.keys(values).length !== Object.keys(parsed).length ||
        Object.keys(parsed).some((key) => values[key] !== parsed[key])
      )
        return result('UNKNOWN');
      if (values.WOLFARI_DEPLOYMENT_PROFILE !== 'single-host-production')
        problem(app.name, 'WOLFARI_DEPLOYMENT_PROFILE', 'invalid');
    }
    const identity = configs.get('identity-service');
    if (identity.WEB_ORIGIN !== origin) problem('identity-service', 'WEB_ORIGIN', 'invalid');
    if (
      !identity.GOOGLE_OAUTH_CLIENT_ID ||
      hashEnv('sha256').update(identity.GOOGLE_OAUTH_CLIENT_ID).digest('hex') !== clientFingerprint
    )
      problem(
        'identity-service',
        'GOOGLE_OAUTH_CLIENT_ID',
        identity.GOOGLE_OAUTH_CLIENT_ID ? 'invalid' : 'missing',
      );
    if (
      !identity.GOOGLE_OAUTH_REDIRECT_URIS?.split(',').some(
        (uri) => uri.trim() === origin + '/auth/google/callback',
      )
    )
      problem(
        'identity-service',
        'GOOGLE_OAUTH_REDIRECT_URIS',
        identity.GOOGLE_OAUTH_REDIRECT_URIS ? 'invalid' : 'missing',
      );
  } catch (error) {
    if (['EACCES', 'EPERM', 'EIO'].includes(error.code)) return result('UNKNOWN');
    // Only expose a validator's key when config.mjs confirms the name independently.
    const key = /^Invalid (?:production|trial) configuration: ([A-Z_]+)$/.exec(error.message)?.[1];
    const matches = key ? apps.filter((app) => forwardedKeys(app, appEnvironment).has(key)) : [];
    if (matches.length === 1 && files.has(matches[0].name)) {
      const name = matches[0].name,
        value = files.get(name)[key];
      problem(name, key, value === undefined ? 'missing' : value === '' ? 'empty' : 'invalid');
    } else problem(service, 'CONFIG', error.code === 'ENOENT' ? 'missing' : 'invalid');
  }
  return result(
    issues.some((i) => !['deprecated', 'unknown'].includes(i.status)) ? 'INVALID' : 'OK',
  );
}
