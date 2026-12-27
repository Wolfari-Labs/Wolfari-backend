// Read Git objects at exact immutable revisions. Never execute downloaded code.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { schemaPaths, diffSchema } from './env-audit.mjs';
import { backendRepo, webRepo, github, requireCheck as check } from './release-candidate.mjs';

const objectId = /^[0-9a-f]{40}$/;
const source = (name) => new URL('../' + name, import.meta.url);
const tools = [
  'scripts/release-local.mjs',
  'scripts/release-ops.mjs',
  'scripts/release-admin.mjs',
  'scripts/release-discovery.mjs',
  'scripts/release-config.mjs',
  'scripts/operator-changes.mjs',
  'scripts/operator-backup.mjs',
  'scripts/release-candidate.mjs',
  'scripts/inspect-candidate.py',
  'scripts/cli-entrypoint.mjs',
  'scripts/env-host.mjs',
  'scripts/env-audit.mjs',
  'scripts/config.mjs',
  'deployment/release-window.py',
  'deployment/request-backup.py',
  'deployment/install-release.sh',
];

export function tree(api, repo, sha, all = false) {
  check(objectId.test(sha), 'Unknown configuration revision.');
  const result = api('repos/' + repo + '/git/trees/' + sha + '?recursive=1');
  check(
    result.truncated === false && Array.isArray(result.tree),
    'Configuration tree unavailable.',
  );
  return new Map(
    result.tree
      .filter((x) =>
        all
          ? x.type !== 'tree'
          : x.type === 'blob' && /^100(644|755)$/.test(x.mode) && objectId.test(x.sha),
      )
      .map((x) => {
        check(
          typeof x.path === 'string' && x.path.length > 0 && objectId.test(x.sha),
          'Invalid tree entry.',
        );
        return [x.path, all ? x.mode + ':' + x.sha : x.sha];
      }),
  );
}

export function text(api, repo, oid) {
  const item = api('repos/' + repo + '/git/blobs/' + oid);
  check(
    item.sha === oid && item.encoding === 'base64' && item.size <= 1024 * 1024,
    'Invalid configuration blob.',
  );
  const bytes = Buffer.from(item.content, 'base64');
  check(bytes.length === item.size && blobId(bytes) === oid, 'Configuration blob mismatch.');
  return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
}

// Git object ID for matching public, versioned source only. No host values enter this function.
function blobId(bytes) {
  return createHash('sha1')
    .update('blob ' + bytes.length + '\0')
    .update(bytes)
    .digest('hex');
}

export function compareContract(before, after, paths, read, log = () => {}) {
  const from = {},
    to = {};
  for (const path of paths) {
    const a = before.get(path),
      b = after.get(path);
    check(a && b, 'Configuration baseline unknown: ' + path);
    if (a === b) continue;
    from[path] = read(a);
    to[path] = read(b);
  }
  if (!Object.keys(from).length) return [];
  const changes = diffSchema(from, to);
  check(changes.status === 'OK', 'Configuration comparison inconclusive.');
  log(
    'Template keys added=' +
      changes.added.length +
      ', removed=' +
      changes.removed.length +
      '. Existing validators still apply.',
  );
  return changes.changed;
}

export function reviewedWebValidator(before, target) {
  // Reviewed addition of the two build-time Travel DSS flags. No host setting changed.
  return (
    before.get('src/lib/config.ts') === 'dcdad4f32f503a346689b0965b2ab0b54ecf073d' &&
    target.get('src/lib/config.ts') === 'aa5e91636dbb4316decc8d462a9762f7831a5cd7'
  );
}

// Only the exact source and target blobs reviewed for this production window.
// The old gateway does not forward either console variable. Reject unknown settings
// so a previously ignored admin flag cannot silently become active on upgrade.
const forwardValidators = {
  backend: [
    [
      'apps/api-gateway/.env.example',
      'ced3e3e15dc48a3870ea8eecd75c5c673fc64944',
      '2b4dd4275687ae47623d4ac4c71384fb569e2080',
    ],
    [
      'apps/automation-service/src/price-watch/price-watch-settings.ts',
      'd6e71645ca69a1846a53d5d99abae7b993e7c14a',
      '97c29d75ef82ada4f98700955552ff4f2a44e210',
    ],
    [
      'packages/common/src/deployment.ts',
      '2166bc79aedc84396ffed21436d7cbcb35a6f233',
      '2371d2c670fffe0df5755067f289ac877e1252b1',
    ],
    [
      'scripts/config.mjs',
      '2e551c455f979956f1c2b10cfc64bd7783921854',
      'ba821f9dfe409416806702c90f3417a8bf7cf797',
    ],
  ],
  web: [
    [
      'src/features/auth/google-oauth.ts',
      'ceae830af6d8b85f5d7be507aa296cd77c40f9dc',
      '26510c5799bd74f4c74cd04cb7926742697702f9',
    ],
    [
      'src/lib/config.ts',
      'aa5e91636dbb4316decc8d462a9762f7831a5cd7',
      'd4141710d331ab5cb8b6d30888a16c333d77c36b',
    ],
    [
      'vite.config.ts',
      '75bd8f975f5f97f63af68f0b00f2a939f4427847',
      'ef51abed2df4d11bb7fc15417908ac207702eb6b',
    ],
  ],
};

// Identity V004 ships with the scoped push worker and MinIO metrics. Only these
// exact Automation configuration changes are expected relative to the DSS pair.
// The host window independently requires the installed 66 release digest.
const identityUpgradeValidators = {
  backend: [
    [
      'apps/automation-service/.env.example',
      'c633294bf0d71c419c5a425ddd1230d535cde74c',
      'cd03723b308af5ad6d6ef5d8f20d7205aaf9159f',
    ],
    [
      'scripts/config.mjs',
      'ba821f9dfe409416806702c90f3417a8bf7cf797',
      '56879fd18e21899879ae36bb5ae8e9a16b8330eb',
    ],
    [
      'scripts/trial.mjs',
      '25099bf27c3e85dbc0d3dc48c109553b6237d89b',
      '132db2355811269fbb4c738f220ebcea2ab7a456',
    ],
    [
      'packages/common/src/production.ts',
      '5319e598df5ee97969d17593c02a762b3830cac0',
      'de889aeddf7fd28e39c94bae5865d9685232547c',
    ],
  ],
  web: [],
};

export function forwardContract(active, key, before, target, files) {
  const pins = active.migration === 'FORWARD_67'
    ? identityUpgradeValidators[key]
    : forwardValidators[key];
  return (
    ['FORWARD_65', 'FORWARD_67'].includes(active.migration) &&
    Array.isArray(pins) &&
    active.config?.unknown === 0 &&
    active.config?.deprecated === 0 &&
    files.length === pins.length &&
    pins.every(
      ([path, from, to]) =>
        files.includes(path) && before.get(path) === from && target.get(path) === to,
    )
  );
}

export function reviewConfig(active, candidate, log, api = github, requireCurrentTools = true) {
  const changes = [];
  for (const [key, repo] of [
    ['backend', backendRepo],
    ['web', webRepo],
  ]) {
    const target = tree(api, repo, candidate[key]);
    const before = active[key] === candidate[key] ? target : tree(api, repo, active[key]);
    const files = compareContract(
      before,
      target,
      schemaPaths[key],
      (id) => text(api, repo, id),
      log,
    );
    const forward = forwardContract(active, key, before, target, files);
    if (active.migration === 'FORWARD_65')
      check(forward, 'Unreviewed 59 to 65 configuration change.');
    if (active.migration === 'FORWARD_67')
      check(forward, 'Unreviewed 66 to 67 configuration change.');
    for (const file of files) {
      if (forward) {
        const step = active.migration === 'FORWARD_67' ? '66 to 67' : '59 to 65';
        log(step + ' configuration pin matched: ' + key + '/' + file);
      } else if (
        key === 'web' &&
        file === 'src/lib/config.ts' &&
        reviewedWebValidator(before, target)
      ) {
        log('Reviewed Web validator transition: Travel DSS build flags.');
      } else changes.push(key + '/' + file);
    }
    if (key === 'backend' && requireCurrentTools) {
      const stale = tools.some(
        (name) =>
          blobId(Buffer.from(readFileSync(source(name), 'utf8').replaceAll('\r\n', '\n'))) !==
          target.get(name),
      );
      check(
        !stale,
        'Operator tools differ from Backend main. Update from a reviewed clean checkout using deployment/WINDOWS_CLI.md.',
      );
    }
  }
  log(
    'Config 06: ' +
      (changes.length ? 'changed ' + changes.join(', ') : 'example and validator contracts match'),
  );
  check(
    changes.every((file) => file.endsWith('.env.example')),
    'Review the changed validator against the host before promotion.',
  );
}

// P0 transports the reviewed, built-in-only auditor via stdin, once per host check.
// Only a public build fingerprint is sent. Config values never leave the host.
export function windowProgram(operation, client) {
  const script = readFileSync(source('deployment/release-window.py'), 'utf8');
  if (operation === 'close') return script;
  check(/^[0-9a-f]{64}$/.test(client), 'Missing public client fingerprint.');
  const audit = readFileSync(source('scripts/env-host.mjs'), 'utf8');
  const js =
    audit +
    '\n' +
    "import { checkTrial } from './scripts/trial.mjs';\n" +
    "import { apps, appEnvironment } from './scripts/config.mjs';\n" +
    "const result=await auditHost({directory:'/etc/wolfari',checkTrial,apps,appEnvironment," +
    "origin:'https://wolfari.thepiece.io.vn',clientFingerprint:'" +
    client +
    "'});\n" +
    'process.stdout.write(JSON.stringify({status:result.status,issues:result.issues}));';
  return 'ENV_AUDIT_B64 = "' + Buffer.from(js).toString('base64') + '"\n' + script;
}
