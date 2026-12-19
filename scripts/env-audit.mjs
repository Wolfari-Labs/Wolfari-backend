import { execFileSync } from 'node:child_process';
import { isAbsolute, join, resolve } from 'node:path';
import { isEntrypoint } from './cli-entrypoint.mjs';
import { apps, appEnvironment, localGoogleOAuth, root, validateInfra } from './config.mjs';
import { forwardedKeys, legacySmtp, parseAssignments, readConfigFile } from './env-host.mjs';

const examples = ['.env.example', ...apps.map((app) => 'apps/' + app.name + '/.env.example')];
export const schemaPaths = {
  backend: [
    ...examples,
    'scripts/config.mjs',
    'scripts/trial.mjs',
    ...['environment', 'deployment', 'production', 'internal-network', 'payos-return'].map(
      (name) => 'packages/common/src/' + name + '.ts',
    ),
    'apps/automation-service/src/smtp-config.ts',
    'apps/automation-service/src/price-watch/price-watch-settings.ts',
    'packages/common/src/infrastructure.module.ts',
  ],
  web: ['.env.example', 'src/lib/config.ts', 'src/features/auth/google-oauth.ts', 'vite.config.ts'],
};

// Node 24's built-in parser can drop comments without rewriting strings or
// regex literals. Scope warnings and parse failures to a clean child. Neither
// source is imported or executed. Unparseable changes stay review-required.
function sameProgram(left, right) {
  if (left.replaceAll('\r\n', '\n') === right.replaceAll('\r\n', '\n')) return true;
  try {
    execFileSync(
      process.execPath,
      [
        '--disable-warning=ExperimentalWarning',
        '--input-type=module',
        '-e',
        `
      import { readFileSync } from 'node:fs';
      import { stripTypeScriptTypes } from 'node:module';
      const [a,b] = JSON.parse(readFileSync(0,'utf8')).map(source =>
        stripTypeScriptTypes(source,{mode:'transform'}));
      process.exitCode = a===b ? 0 : 1;
    `,
      ],
      {
        cwd: root,
        env: {},
        input: JSON.stringify([left, right]),
        stdio: ['pipe', 'ignore', 'ignore'],
        windowsHide: true,
        timeout: 5000,
      },
    );
    return true;
  } catch {
    return false;
  }
}

export function diffSchema(before, after) {
  const added = [],
    removed = [],
    changed = [],
    unknown = [];
  const files = new Set([...Object.keys(before ?? {}), ...Object.keys(after ?? {})]);
  for (const file of [...files].sort()) {
    if (!schemaPaths.backend.includes(file) && !schemaPaths.web.includes(file)) {
      unknown.push('UNRECOGNIZED_SCHEMA');
      continue;
    }
    const left = before?.[file],
      right = after?.[file];
    if (typeof left !== 'string' || typeof right !== 'string') {
      unknown.push(file);
      continue;
    }
    if (!file.endsWith('.env.example')) {
      if (!sameProgram(left, right)) changed.push(file);
      continue;
    }
    try {
      const a = parseAssignments(left),
        b = parseAssignments(right);
      if (a.duplicates.size || b.duplicates.size) {
        unknown.push(file);
        continue;
      }
      const keys = new Set([...Object.keys(a.values), ...Object.keys(b.values)]);
      for (const key of [...keys].sort()) {
        if (!Object.hasOwn(a.values, key)) added.push({ file, key });
        if (!Object.hasOwn(b.values, key)) removed.push({ file, key });
        if (a.values[key] !== b.values[key] && !changed.includes(file)) changed.push(file);
      }
    } catch {
      unknown.push(file);
    }
  }
  return {
    status: unknown.length || !files.size ? 'UNKNOWN' : 'OK',
    added,
    removed,
    changed,
    unknown,
  };
}

// CLI paths are fixed relative to this reviewed checkout. On Windows first reject
// mapped/subst drives, short names and reparse points including cloud placeholders.
export function localFile(file) {
  if (
    !isAbsolute(file) ||
    resolve(file) !== file ||
    /(?:^|[\\/])wolfari-deploy(?:[\\/]|$)/i.test(file)
  )
    throw new Error('UNSAFE_PATH');
  if (process.platform === 'win32') {
    if (
      !/^[a-z]:\\/i.test(file) ||
      /[~:]/.test(file.slice(2)) ||
      file
        .split('\\')
        .some(
          (part) =>
            /[. ]$/.test(part) || /^(?:CON|PRN|AUX|NUL|COM[0-9]|LPT[0-9])(?:\.|$)/i.test(part),
        )
    )
      throw new Error('UNSAFE_PATH');
    const mappings = execFileSync('C:\\Windows\\System32\\subst.exe', [], {
      env: { SystemRoot: 'C:\\Windows' },
      cwd: 'C:\\Windows',
      encoding: 'utf8',
      timeout: 5000,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    if (
      mappings
        .split(/\r?\n/)
        .some((line) => line.toUpperCase().startsWith(file.slice(0, 2).toUpperCase()))
    )
      throw new Error('UNSAFE_DRIVE');
    execFileSync(
      'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
      [
        '-NonInteractive',
        '-NoProfile',
        '-Command',
        String.raw`
        $ErrorActionPreference='Stop'
        $p=$env:WOLFARI_CHECK_FILE
        $drive=$p.Substring(0,2)
        $volume=[IO.DriveInfo]::new($drive)
        if ($volume.DriveType -ne 3) {exit 1}
        $part=$drive
        foreach ($name in $p.Substring(3).Split('\')) {
          $part=$part+'\'+$name
          if (-not [IO.File]::Exists($part) -and -not [IO.Directory]::Exists($part)) {break}
          $attr=[IO.File]::GetAttributes($part)
          if (($attr -band 0x441400) -ne 0) {exit 1}
        }
      `,
      ],
      {
        env: { SystemRoot: 'C:\\Windows', WOLFARI_CHECK_FILE: file },
        cwd: 'C:\\Windows',
        windowsHide: true,
        timeout: 10000,
        stdio: 'ignore',
      },
    );
  } else if (/^\/mnt\//.test(file)) throw new Error('UNVERIFIED_MOUNT');
  return readConfigFile(file);
}

export function inspectApp(app, text, validate, extra = {}, allowOverrides = false) {
  const { values, duplicates } = parseAssignments(text);
  const known = forwardedKeys(app, appEnvironment);
  const issues = [];
  const report = (key, status) => issues.push({ service: app.name, key, status });
  for (const key of duplicates) report(known.has(key) ? key : 'SETTING', 'duplicate');
  if (Object.keys(values).some((key) => !known.has(key))) report('SETTING', 'unknown');
  if (app.name === 'automation-service' && legacySmtp(values)) report('SMTP_HOST', 'deprecated');
  const effective = appEnvironment(app, { ...values, ...extra }, {});
  try {
    validate(effective, app.name);
    for (const key of known) {
      if (effective[key] === '' || effective[key] === undefined)
        report(key, effective[key] === '' ? 'empty' : 'optional');
    }
  } catch (error) {
    const key = /^(?:Invalid (?:production|trial) configuration: )?([A-Z_]+)(?: must be .*)?$/.exec(
      error.message,
    )?.[1];
    if (!known.has(key)) report('CONFIG', 'invalid');
    else
      report(
        key,
        effective[key] === undefined ? 'missing' : effective[key] === '' ? 'empty' : 'invalid',
      );
    return { status: 'INVALID', issues };
  }
  return { status: duplicates.size && !allowOverrides ? 'INVALID' : 'OK', issues };
}

export async function checkProfile(profile, checkout = root) {
  if (
    !['dev', 'demo', 'production'].includes(profile) ||
    !isAbsolute(checkout) ||
    resolve(checkout) !== checkout ||
    /(?:^|[\\/])wolfari-deploy(?:[\\/]|$)/i.test(checkout)
  )
    return { status: 'UNKNOWN', issues: [] };
  const production = profile === 'production';
  if (production && process.platform !== 'linux') return { status: 'UNKNOWN', issues: [] };
  const base = production
    ? '/etc/wolfari'
    : profile === 'dev'
      ? checkout
      : join(checkout, '.local', 'demo');
  const issues = [];
  let service = 'infra';
  let status = 'OK';
  try {
    const { validateAppEnvironment } = (await import('../packages/common/dist/index.js')).default;
    const infra = parseAssignments(localFile(join(base, '.env')));
    if (!production) validateInfra(infra.values);
    if (infra.duplicates.size) {
      issues.push({ service, key: 'SETTING', status: 'duplicate' });
      if (profile !== 'demo') status = 'INVALID';
    }
    for (const app of apps) {
      service = app.name;
      const text = localFile(join(base, 'apps', service, '.env'));
      const { values } = parseAssignments(text);
      const fallback =
        profile === 'dev' && service === 'identity-service' && values.NODE_ENV === 'development'
          ? await localGoogleOAuth(values, () => infra.values)
          : {};
      const report = inspectApp(app, text, validateAppEnvironment, fallback, profile === 'demo');
      if (!production && app.service === 'automation') {
        const { smtpConfiguration } = (
          await import('../apps/automation-service/dist/smtp-config.js')
        ).default;
        const { workerSettings } = (
          await import('../apps/automation-service/dist/price-watch/price-watch-settings.js')
        ).default;
        const config = { get: (key) => values[key] };
        for (const [key, validate] of [
          ['SMTP_CONFIGURATION', smtpConfiguration],
          ['PRICE_WATCH_SETTINGS', workerSettings],
        ]) {
          try {
            validate(config);
          } catch {
            status = 'INVALID';
            issues.push({ service, key, status: 'invalid' });
          }
        }
      }
      issues.push(...report.issues);
      // initEnvironment appends demo overrides; the loader deliberately uses the final assignment.
      if (report.status !== 'OK') status = 'INVALID';
      if (
        production
          ? values.WOLFARI_DEPLOYMENT_PROFILE !== 'single-host-production'
          : (values.NODE_ENV ?? 'development') !== 'development' ||
            (profile === 'demo' && values.WOLFARI_ISOLATED_ENV !== '1')
      ) {
        status = 'INVALID';
        issues.push({ service, key: 'NODE_ENV', status: 'invalid' });
      }
    }
    if (production) {
      service = 'instance';
      localFile(join(base, 'trial-instance.json'));
      await (await import('./trial.mjs')).checkTrial(base);
    }
  } catch (error) {
    status = ['EACCES', 'EPERM', 'ERR_MODULE_NOT_FOUND', 'MODULE_NOT_FOUND'].includes(error.code)
      ? 'UNKNOWN'
      : 'INVALID';
    issues.push({
      service,
      key: 'CONFIG',
      status: error.code === 'ENOENT' ? 'missing' : 'invalid',
    });
  }
  return { status, issues };
}

const help = [
  'node scripts/env-audit.mjs check dev|demo|production [--json]',
  'node scripts/env-audit.mjs names [--json]',
  'node scripts/env-sync.mjs --help',
  'Read-only. 0 OK, 1 invalid, 2 usage or unverified. Production checks /etc/wolfari on Linux.',
  'Use release-ops plan for the two-revision schema comparison and public Web client check.',
].join('\n');

if (isEntrypoint(import.meta)) {
  const args = process.argv.slice(2);
  const json = args.at(-1) === '--json';
  if (json) args.pop();
  const [command, profile] = args;
  if (!args.length || command === '--help') console.log(help);
  else {
    let report;
    try {
      if (
        command === 'check' &&
        args.length === 2 &&
        ['dev', 'demo', 'production'].includes(profile)
      )
        report = await checkProfile(profile);
      else if (command === 'names' && args.length === 1) {
        const templates = Object.fromEntries(
          examples.map((file) => [file, localFile(join(root, file))]),
        );
        const allowed = Object.fromEntries(
          examples.map((file, index) => [
            file,
            index
              ? [...forwardedKeys(apps[index - 1], appEnvironment)]
                  .map((key) => key + '=')
                  .join('\n')
              : templates[file],
          ]),
        );
        report = diffSchema(templates, allowed);
      } else report = { status: 'USAGE' };
    } catch {
      report = { status: 'UNKNOWN' };
    }
    if (json) console.log(JSON.stringify(report));
    else {
      console.log(report.status);
      if (report.issues)
        for (const issue of report.issues.filter((i) => i.status !== 'optional'))
          console.log(issue.service, issue.key, issue.status);
      if (report.added)
        for (const kind of ['added', 'removed'])
          for (const item of report[kind])
            console.log(item.file, item.key, kind === 'added' ? 'forwarded-only' : 'example-only');
      if (report.status === 'USAGE') console.log(help);
    }
    process.exitCode = report.status === 'OK' ? 0 : report.status === 'INVALID' ? 1 : 2;
  }
}
