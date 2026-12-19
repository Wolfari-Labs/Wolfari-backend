import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
// @ts-expect-error CLI modules do not ship declaration files.
import { runOps } from './wolfari-ops.mjs';
// @ts-expect-error CLI modules do not ship declaration files.
import { probeHealth } from './trial-health.mjs';

const current = '/srv/wolfari/current';
const release = '/srv/wolfari/releases/aaaaaaaaaaaa-bbbbbbbbbbbb';
const cwd = release + '/Wolfari-backend';
const identity = 'wolfari@identity-service.service';
const digest = 'c'.repeat(64);
const id = 'ab938c7a-b135-4f1d-85df-06a587ca2130';
const secret = 'CANARY_SECRET';
const checksum = createHash('sha256').update('fixture').digest('hex');
const portKeys = [
  'GATEWAY',
  'IDENTITY',
  'TRIP',
  'TRAVEL',
  'FINANCE',
  'AUTOMATION',
  'EXPORT_WORKER',
];

// Every OS, network, clock and process boundary is a fixture. No host fallback.
function fixture() {
  const state = {
    pid: 101,
    launch: 'node scripts/trial.mjs',
    configMode: 0o640,
    missingPid: false,
    unsafeFile: '',
    receipt: digest,
    journal: '',
    marker: 'wolfari-production',
    current,
    processCwd: cwd,
    container: 'healthy',
    config:
      'PASS single-host-production config, paired secrets and migration checksums. Registration: closed.',
    readiness:
      'PASS local VPS release checks. Verify public HTTPS and enabled providers separately.',
    restart: 'ok',
    manifest: {
      kind: 'paired-prebuilt-v2',
      platform: 'linux/amd64',
      repositories: { 'Wolfari-backend': 'a'.repeat(40), 'Wolfari-web-new': 'b'.repeat(40) },
      files: {
        'Wolfari-backend/scripts/trial.mjs': checksum,
        'Wolfari-backend/scripts/production-readiness.mjs': checksum,
      },
    },
  };
  const io = {
    wait: vi.fn(async () => {}),
    statfs: vi.fn(async () => ({
      bavail: 10n,
      bsize: 1048576n,
      blocks: 50n,
      ffree: 10n,
      files: 30n,
    })),
    realpath: vi.fn(async (path: string) => {
      if (path === state.current) return release;
      if (/^\/proc\/\d+\/cwd$/.test(path)) return state.processCwd;
      throw new Error(secret);
    }),
    lstat: vi.fn(async (path: string) => {
      if (state.missingPid && path === '/proc/101') throw new Error(secret);
      const file = /\.(mjs|json|prepared|env)$/.test(path);
      const config = path.startsWith('/etc/wolfari') && path !== '/etc/wolfari/.env';
      return {
        uid: path === state.unsafeFile ? 123 : 0,
        gid: config ? 123 : 0,
        size: 60,
        mode: config ? (file ? state.configMode : 0o750) : file ? 0o600 : 0o755,
        isDirectory: () => !file,
        isFile: () => file,
        isSymbolicLink: () => path === current,
      };
    }),
    read: vi.fn(async (path: string) => {
      if (path.endsWith('/trial-instance.json'))
        return JSON.stringify({
          profile: 'single-host-production',
          project: state.marker,
          origin: 'https://wolfari.thepiece.io.vn',
        });
      if (path.endsWith('/release-manifest.json')) return JSON.stringify(state.manifest);
      if (path.endsWith('/.prepared')) return state.receipt + '\n';
      if (path.startsWith('/etc/wolfari/apps/') && path.endsWith('/.env'))
        return (
          portKeys.map((key, i) => key + '_PORT="' + (3100 + i) + '"').join('\n') +
          '\nTOKEN=' +
          secret
        );
      if (path.endsWith('.mjs')) return 'fixture';
      throw new Error(secret);
    }),
    probe: vi.fn(async (service: string, port: string, endpoint: string) =>
      probeHealth(service, port, endpoint, {
        request: async () => Response.json({ status: 'ok', service, secret }),
      }),
    ),
    run: vi.fn(async (file: string, args: string[], timeout?: number) => {
      const unit = args.at(-1)!;
      if (file === '/usr/bin/systemctl' && args[0] === 'show') {
        const infra = unit === 'wolfari-infra.service';
        return [
          'LoadState=loaded',
          'ActiveState=active',
          'NRestarts=3',
          'Result=success',
          'ExecMainStatus=0',
          'Type=' + (infra ? 'oneshot' : 'simple'),
          'SubState=' + (infra ? 'exited' : 'running'),
          'MainPID=' + (infra ? 0 : unit === identity ? state.pid : 102),
          'User=wolfari',
          'Group=wolfari',
          'WorkingDirectory=' + current + '/Wolfari-backend',
          'ExecStart={ path=/usr/bin/env ; argv[]=/usr/bin/env ' +
            state.launch +
            ' start ' +
            unit.slice(8, -8) +
            ' ; ignore_errors=no ; }',
        ].join('\n');
      }
      if (file === '/usr/bin/docker')
        return 'running ' + (unit.includes('driving') ? 'none' : state.container);
      if (file === '/usr/bin/journalctl') return state.journal;
      if (file === '/usr/bin/id') return '123';
      if (file === process.execPath && args[0] === cwd + '/scripts/trial.mjs' && unit === 'check')
        return state.config;
      if (file === process.execPath && args[0] === cwd + '/scripts/production-readiness.mjs')
        return state.readiness;
      if (file === '/usr/bin/flock' && timeout === 45000) {
        if (state.restart === 'timeout') throw new Error(secret);
        if (state.restart === 'ok') state.pid++;
        return '';
      }
      throw new Error(secret);
    }),
  };
  return { io, state, call: (...argv: string[]) => runOps(argv, io) };
}

describe('wolfari-ops', () => {
  it('starts from the minimal reviewed bundle through current without application dependencies', () => {
    const scratch = mkdtempSync(resolve('.ops-fixture-'));
    try {
      const lib = join(scratch, 'lib');
      mkdirSync(lib);
      for (const file of [
        'wolfari-ops.mjs',
        'cli-entrypoint.mjs',
        'config.mjs',
        'trial-health.mjs',
      ])
        copyFileSync(join('scripts', file), join(lib, file));
      symlinkSync(lib, join(scratch, 'current'), process.platform === 'win32' ? 'junction' : 'dir');
      for (const path of ['current/wolfari-ops.mjs', join(lib, 'wolfari-ops.mjs')]) {
        const result = spawnSync(process.execPath, [path, '--help'], {
          cwd: scratch,
          encoding: 'utf8',
          timeout: 5000,
        });
        expect(result).toMatchObject({
          status: 0,
          stdout: expect.stringContaining('restart APP --execute'),
        });
      }
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  });
  it('executes the entry point, exits on invalid arguments and stays silent when imported', () => {
    const cli = 'scripts/wolfari-ops.mjs';
    const invoke = (...args: string[]) =>
      spawnSync(process.execPath, args, { encoding: 'utf8', timeout: 5000 });
    expect(invoke(cli, '--help')).toMatchObject({
      status: 0,
      stdout: expect.stringContaining('restart APP --execute'),
    });
    expect(invoke(cli, 'bad')).toMatchObject({ status: 2 });
    expect(invoke('--input-type=module', '-e', "import './scripts/wolfari-ops.mjs'")).toMatchObject(
      { status: 0, stdout: '', stderr: '' },
    );
  });
  it('reports seven processes, Caddy, successful oneshot and four containers without reading config', async () => {
    const { io, call, state } = fixture();
    const status = await call('status', '--json');
    expect(status.exit).toBe(0);
    const { results } = JSON.parse(status.output);
    expect(results).toHaveLength(13);
    expect(results).toContainEqual(
      expect.objectContaining({ check: 'wolfari-infra.service', pid: 0, sub: 'exited', ok: true }),
    );
    expect(results).toContainEqual(
      expect.objectContaining({ check: identity, pid: 101, restarts: 3, ok: true }),
    );
    expect(io.read).not.toHaveBeenCalled();
    expect(io.probe).not.toHaveBeenCalled();
    state.pid = 0;
    expect(await call('status')).toMatchObject({
      exit: 1,
      output: expect.stringContaining('FAIL ' + identity),
    });
    state.pid = 101;
    state.container = 'unhealthy';
    expect((await call('status')).exit).toBe(1);
  });
  it('fails closed when the host cannot be queried or emits unexpected text', async () => {
    const { io, call } = fixture();
    io.run.mockRejectedValue(new Error(secret));
    for (const cmd of ['status', 'errors', 'doctor']) {
      const result = await call(cmd);
      expect(result.exit).toBe(1);
      expect(result.output).not.toContain(secret);
    }
  });
  it('rejects a PID that disappeared after systemctl show returned', async () => {
    const { state, call } = fixture();
    state.missingPid = true;
    expect(await call('status')).toMatchObject({
      exit: 1,
      output: expect.stringContaining('PID_UNAVAILABLE'),
    });
    expect((await call('version')).output).toContain('processesMatched=6');
  });
  it('does not run release scripts after an untrusted receipt or a current switch', async () => {
    const { state, io, call } = fixture();
    state.receipt = secret;
    const invalid = await call('version');
    expect(invalid.exit).toBe(1);
    expect(invalid.output).toContain('PREPARED_MISSING_OR_INVALID');
    expect(invalid.output).not.toContain(secret);
    state.receipt = digest;
    state.unsafeFile = release + '/.prepared';
    expect((await call('doctor', '--full')).output).toContain('NO_VERIFIED_RELEASE');
    state.unsafeFile = '';
    io.realpath
      .mockResolvedValueOnce(release)
      .mockImplementation(async (path) =>
        path === current ? '/srv/wolfari/releases/cccccccccccc-bbbbbbbbbbbb' : cwd,
      );
    expect(await call('doctor', '--full')).toMatchObject({
      exit: 1,
      output: expect.stringContaining('CURRENT_CHANGED'),
    });
    expect(io.run.mock.calls.some(([file]) => file === process.execPath)).toBe(false);
  });
  it('requires an active pair and distinguishes prepared, process and public evidence', async () => {
    const { call, state } = fixture();
    const report = await call('version', '--expect-digest', digest, '--json');
    expect(JSON.parse(report.output).results[0]).toMatchObject({
      release,
      prepared: digest,
      backend: 'a'.repeat(40),
      web: 'b'.repeat(40),
      pairMatch: true,
      digestMatch: true,
      processesMatched: 7,
      publicServing: 'unverified',
      ok: true,
    });
    expect((await call('version', '--expect-digest', 'd'.repeat(64))).exit).toBe(1);
    state.processCwd = '/srv/wolfari/releases/previous/Wolfari-backend';
    expect(await call('version')).toMatchObject({
      exit: 1,
      output: expect.stringContaining('processesMatched=0'),
    });
    state.processCwd = cwd;
    state.manifest.repositories['Wolfari-web-new'] = 'd'.repeat(40);
    expect(await call('version')).toMatchObject({
      exit: 1,
      output: expect.stringContaining('pairMatch=false'),
    });
    state.manifest.repositories['Wolfari-web-new'] = secret;
    expect((await call('version')).output).not.toContain(secret);
    expect((await call('version')).output).toContain('MANIFEST_MISSING_OR_INVALID');
    state.current = 'missing';
    expect((await call('version')).output).toContain('CURRENT_MISSING_OR_UNSAFE');
  });
  it('requires all 14 endpoint checks and only reads app settings', async () => {
    const { call, io } = fixture();
    const result = await call('health', '--json');
    expect(result.exit).toBe(0);
    expect(result.output).not.toContain(secret);
    expect(io.probe).toHaveBeenCalledTimes(14);
    expect(io.probe).toHaveBeenCalledWith('api-gateway', '3100', 'dependencies');
    expect(io.probe.mock.calls.filter(([app]) => app === 'export-worker')).toEqual([
      ['export-worker', '3106', 'live'],
    ]);
    expect(io.read.mock.calls.every(([path]) => path.startsWith('/etc/wolfari/apps/'))).toBe(true);
    expect(io.run).not.toHaveBeenCalled();
  });
  it.each([
    [
      'CONNECTION_FAILED',
      async () => {
        throw new TypeError(secret);
      },
    ],
    [
      'TIMEOUT',
      async () => {
        throw new DOMException(secret, 'TimeoutError');
      },
    ],
    ['HTTP_ERROR', async () => new Response(secret, { status: 503 })],
    ['INVALID_JSON', async () => new Response(secret)],
    ['WRONG_SERVICE', async () => Response.json({ status: 'ok', service: secret })],
    [
      'UNHEALTHY',
      async () => Response.json({ status: 'down', service: 'identity-service', secret }),
    ],
  ] as const)('reports %s on one app without masking others', async (code, request) => {
    const { call, io } = fixture();
    io.probe.mockImplementation(async (service, port, endpoint) =>
      probeHealth(service, port, endpoint, {
        request:
          service === 'identity-service' && endpoint === 'ready'
            ? request
            : async () => Response.json({ status: 'ok', service }),
      }),
    );
    const result = await call('health');
    expect(result.exit).toBe(1);
    expect(result.output).toContain('FAIL identity-service/ready code=' + code);
    expect(result.output).toContain('OK export-worker/live');
    expect(result.output).not.toContain(secret);
    expect(io.probe).toHaveBeenCalledTimes(14);
  });
  it('never falls back to default ports on missing configuration', async () => {
    const { call, io } = fixture();
    io.read
      .mockResolvedValueOnce('GATEWAY_PORT=3000/path')
      .mockRejectedValueOnce(new Error(secret));
    const result = await call('health');
    expect(result.exit).toBe(1);
    expect(result.output).toContain('INVALID_PORT');
    expect(result.output).toContain('CONFIG_UNREADABLE');
    expect(result.output).not.toContain(secret);
    expect(io.probe).toHaveBeenCalledTimes(9);
  });

  it('projects only trusted journal fields, fixed codes and valid UUIDs', async () => {
    const { call, io, state } = fixture();
    const line = (message: unknown, unit = identity, priority = '6') =>
      JSON.stringify({
        _SYSTEMD_UNIT: unit,
        __REALTIME_TIMESTAMP: '1770000000000000',
        PRIORITY: priority,
        MESSAGE: typeof message === 'string' ? message : JSON.stringify(message),
      });
    const sensitive =
      'name@example.org ?access_token=hidden Cookie: abc OTP 123456 .env\n at user.js:77 ' + secret;
    state.journal = [
      line({
        level: 'error',
        service: secret,
        correlation_id: id,
        trace: sensitive,
        message: { code: 'ECONNREFUSED', detail: sensitive },
      }),
      line({
        level: 'error',
        code: secret,
        request_id: sensitive,
        timestamp: sensitive,
        message: sensitive,
      }),
      line(sensitive, identity, '3'),
      line({ level: 'info', code: 'NOT_FOUND' }),
      line({ level: 'fatal', requestId: id, code: 'ETIMEDOUT' }, 'wolfari@api-gateway.service'),
      line({ level: 'error', requestId: id, code: 'UNKNOWN' }, 'caddy.service'),
      'not JSON ' + sensitive,
    ].join('\n');
    const logs = await call('logs', 'identity');
    const errors = await call('errors');
    for (const result of [logs, errors]) {
      expect(result.exit).toBe(0);
      expect(result.output).toContain('timestamp=2026-02-02T02:40:00.000Z');
      expect(result.output).toContain('code=ECONNREFUSED requestId=' + id);
      expect(result.output).toContain('code=UNCLASSIFIED');
      expect(result.output).not.toMatch(
        /CANARY|example|hidden|Cookie|123456|\.env|user\.js|UNKNOWN/,
      );
    }
    expect(logs.output).toContain('NOT_FOUND');
    expect(logs.output).not.toContain('ETIMEDOUT');
    expect(errors.output).toContain('ETIMEDOUT');
    expect(errors.output).not.toContain('NOT_FOUND');
    expect(io.run.mock.calls[0][1]).toEqual(
      expect.arrayContaining(['--since=-15min', '--lines=50', '--unit=' + identity]),
    );
    state.journal = '';
    expect((await call('errors')).output).toContain('NO_MATCHING_RECORDS_IN_SAMPLE');
  });
  it('uses trusted, pinned scripts, requires explicit completion and opts into full readiness', async () => {
    const { call, io, state } = fixture();
    const result = await call('doctor');
    expect(result.exit, result.output).toBe(0);
    expect(io.run.mock.calls.filter(([file]) => file === process.execPath)).toEqual([
      [process.execPath, [cwd + '/scripts/trial.mjs', 'check'], 20000],
    ]);
    expect((await call('doctor', '--full')).exit).toBe(0);
    expect(io.run).toHaveBeenCalledWith(
      process.execPath,
      [cwd + '/scripts/production-readiness.mjs'],
      120000,
    );
    state.readiness = '';
    expect(await call('doctor', '--full')).toMatchObject({
      exit: 1,
      output: expect.stringContaining('NO_COMPLETION_EVIDENCE'),
    });
    state.config = '';
    expect((await call('doctor')).exit).toBe(1);
    state.manifest.files['Wolfari-backend/scripts/trial.mjs'] = 'f'.repeat(64);
    expect((await call('doctor')).output).toContain('SCRIPT_MISMATCH');
  });
  it('rejects unsafe marker, permissions and systemd launch configuration', async () => {
    const { call, io, state } = fixture();
    state.marker = 'wolfari-trial';
    expect((await call('doctor')).exit).toBe(1);
    state.marker = 'wolfari-production';
    state.configMode = 0o644;
    expect((await call('doctor')).exit).toBe(1);
    expect(io.probe).not.toHaveBeenCalled();
    expect(io.run.mock.calls.some(([file]) => file === process.execPath)).toBe(false);
    state.configMode = 0o640;
    state.launch = 'node ' + secret;
    const result = await call('doctor');
    expect(result.exit).toBe(1);
    expect(result.output).not.toContain(secret);
    expect((await call('restart', 'identity', '--execute')).exit).toBe(1);
    expect(io.run.mock.calls.some(([file]) => file === '/usr/bin/flock')).toBe(false);
  });
  it('only queries space and inode counters on fixed mounts', async () => {
    const { call, io } = fixture();
    expect(await call('disk')).toMatchObject({
      exit: 0,
      output: expect.stringContaining('availableMiB=10 totalMiB=50 inodesFree=10 inodesTotal=30'),
    });
    expect(io.statfs).toHaveBeenCalledTimes(4);
    expect(io.run).not.toHaveBeenCalled();
    expect(io.read).not.toHaveBeenCalled();
    io.statfs.mockRejectedValueOnce(new Error(secret));
    expect((await call('disk')).exit).toBe(1);
  });
  it('rejects every unknown or unconfirmed command before any host call', async () => {
    const { call, io } = fixture();
    for (const invalid of [
      'all',
      '*',
      '../identity',
      'ssh',
      'sudo',
      'caddy',
      'identity.service',
      'identity;id',
      'identity\n',
      '--help',
      '__proto__',
      '$(id)',
      'identity && id',
      'identity*',
    ]) {
      expect((await call('restart', invalid, '--execute')).exit).toBe(2);
      expect((await call('logs', invalid)).exit).toBe(2);
    }
    for (const args of [
      ['restart', 'identity'],
      ['restart', 'identity', '--execute', '--force'],
      ['restart', 'identity', '--execute', '--json'],
      ['doctor', '--full', '--full'],
      ['logs', 'identity', '-f'],
      ['status', '--json', '--json'],
    ])
      expect((await call(...args)).exit).toBe(2);
    expect(io.run).not.toHaveBeenCalled();
    expect(io.read).not.toHaveBeenCalled();
  });
  it('restarts only one allowlisted unit, under lock, and probes the new PID', async () => {
    const { call, io } = fixture();
    expect((await call('restart', 'identity', '--execute')).exit).toBe(0);
    expect(io.run.mock.calls.filter(([file]) => file === '/usr/bin/flock')).toEqual([
      [
        '/usr/bin/flock',
        [
          '--nonblock',
          '--no-fork',
          '/run/lock/wolfari-release.lock',
          '/usr/bin/systemctl',
          '--no-ask-password',
          'restart',
          identity,
        ],
        45000,
      ],
    ]);
    expect(io.probe.mock.calls).toEqual([
      ['identity-service', '3101', 'live'],
      ['identity-service', '3101', 'ready'],
    ]);
  });
  it.each(['timeout', 'unchanged', 'health'])(
    'does not repeat restart or report success on %s',
    async (mode) => {
      const { call, state, io } = fixture();
      if (mode === 'health') io.probe.mockRejectedValue(new Error(secret));
      else state.restart = mode;
      const result = await call('restart', 'identity', '--execute');
      expect(result.exit).toBe(1);
      expect(result.output).not.toContain(secret);
      expect(io.run.mock.calls.filter(([file]) => file === '/usr/bin/flock')).toHaveLength(1);
      expect(io.wait).toHaveBeenCalledTimes(mode === 'timeout' ? 0 : 4);
    },
  );
});
