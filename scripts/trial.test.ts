import { mkdtemp, readFile, writeFile, rm, rename } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
// JS CLI modules are tested against disposable filesystem configuration, not a live database.
// @ts-expect-error CLI module has no declaration file.
import { checkTrial, initTrial, composeArgs, configDirectory, readTrialApp, checkMarker, main, confirmStorage } from './trial.mjs';
// @ts-expect-error CLI module has no declaration file.
import { apps, appEnvironment } from './config.mjs';
const scratch: string[] = [];
afterEach(async () => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  for (const path of scratch.splice(0)) await rm(path, { recursive: true, force: true });
});
describe('trial configuration tooling', () => {
  it('validates a complete production configuration without contacting providers', async () => {
    const temp = await mkdtemp(join(tmpdir(), 'wolfari-production-test-'));
    scratch.push(temp);
    const path = join(temp, 'config');
    const publicUrl = 'https://wolfari.thepiece.io.vn';
    await expect(initTrial(path, { production: true, publicUrl: 'http://localhost:5173' }))
      .rejects.toThrow('INVALID_PUBLIC_ORIGIN');
    vi.stubEnv('WOLFARI_CONFIG_DIR', path);
    await main(['init', '--production', '--origin', publicUrl]);
    const marker = await checkMarker(path);
    expect(marker).toMatchObject({
      profile: 'single-host-production', project: 'wolfari-production', origin: publicUrl,
    });
    expect(composeArgs(path, ['config', '--quiet'], marker.project)).toContain('wolfari-production');
    await expect(checkTrial(path)).rejects.toThrow('SMTP_PASSWORD');
    const adjust = async (name: string, replacements: Record<string, string>) => {
      const file = join(path, 'apps', name, '.env');
      let contents = await readFile(file, 'utf8');
      for (const [key, value] of Object.entries(replacements)) {
        const setting = key + '=' + JSON.stringify(value);
        const pattern = new RegExp('^' + key + '=.*$', 'm');
        contents = pattern.test(contents) ? contents.replace(pattern, setting) : contents + setting + '\n';
      }
      await writeFile(file, contents);
    };
    await adjust('automation-service', { SMTP_PASSWORD: 'unit-password' });
    await expect(checkTrial(path)).rejects.toThrow('SMTP_RESEND_CREDENTIALS');
    await adjust('automation-service', { SMTP_PASSWORD: 're_unit_test_key_0001' });
    const initial = await checkTrial(path);
    expect(initial.get('automation-service')).toMatchObject({
      SMTP_HOST: 'smtp.resend.com', SMTP_USER: 'resend', SMTP_PORT: '465',
      SMTP_SECURE: 'true', SMTP_REQUIRE_TLS: 'false',
    });
    expect(() => confirmStorage(initial, ['PROVISION_TRIAL_STORAGE'])).toThrow('CONFIRMATION_REQUIRED');
    expect(() => confirmStorage(initial, ['PROVISION_PRODUCTION_STORAGE'])).not.toThrow();
    expect(initial.get('identity-service').IDENTITY_REGISTRATION_MODE).toBe('closed');
    expect(initial.get('finance-service').PAYOS_MODE).toBe('disabled');
    expect(initial.get('api-gateway').TRAVEL_HTTP_URL).toBe('http://127.0.0.1:3103');
    const identity = apps.find((a: { name: string }) => a.name === 'identity-service');
    const isolated = appEnvironment(identity, initial.get('identity-service'), {
      PATH: 'bin', EXPO_PUSH_ACCESS_TOKEN: 'ambient', NODE_TLS_REJECT_UNAUTHORIZED: '0',
    });
    expect(isolated.PATH).toBe('bin');
    expect(isolated.EXPO_PUSH_ACCESS_TOKEN).toBeUndefined();
    expect(isolated.NODE_TLS_REJECT_UNAUTHORIZED).toBeUndefined();
    expect(isolated.IDENTITY_REGISTRATION_MODE).toBe('closed');
    const auto = 'automation-service';
    const trialScope = {
      PUSH_DELIVERY_ENABLED: 'true',
      PUSH_DELIVERY_MODE: 'trial',
      PUSH_DELIVERY_STARTED_AT: '',
      PUSH_TRIAL_USER_ID: '44444444-0000-4000-8000-000000000001',
      PUSH_TRIAL_STARTED_AT: '2026-12-28T03:00:00Z',
      EXPO_PUSH_ACCESS_TOKEN: 'fixture-access',
    };
    const metrics = {
      ADMIN_MINIO_METRICS_URL: 'http://127.0.0.1:9000/minio/metrics/v3/cluster/usage/objects',
      ADMIN_MINIO_METRICS_TOKEN: 'fixture-monitor',
    };
    const privateConfig = { ...trialScope, ...metrics };
    const automationFile = join(path, 'apps', auto, '.env');
    const beforeTrial = await readFile(automationFile, 'utf8');
    await adjust(auto, privateConfig);
    const configured = (await checkTrial(path)).get(auto);
    const automationApp = apps.find((a: { name: string }) => a.name === auto);
    expect(appEnvironment(automationApp, configured, {})).toMatchObject(privateConfig);
    for (const other of apps.filter((a: { name: string }) => a.name !== auto)) {
      for (const nodeEnv of ['development', 'production']) {
        const child = appEnvironment(other, { ...privateConfig, NODE_ENV: nodeEnv }, privateConfig);
        for (const key of Object.keys(privateConfig)) expect(child[key]).toBeUndefined();
      }
    }
    for (const bad of [
      { PUSH_DELIVERY_MODE: '' },
      { PUSH_DELIVERY_MODE: 'all' },
      { PUSH_DELIVERY_STARTED_AT: '2026-12-28T03:00:00Z' },
      { PUSH_TRIAL_STARTED_AT: 'yesterday' },
      { PUSH_TRIAL_USER_ID: '' },
    ]) {
      await adjust(auto, { ...trialScope, ...bad });
      await expect(checkTrial(path)).rejects.toThrow('INVALID_PUSH_DELIVERY_SCOPE');
    }
    const allScope = {
      ...trialScope,
      PUSH_DELIVERY_MODE: 'all',
      PUSH_TRIAL_USER_ID: '',
      PUSH_TRIAL_STARTED_AT: '',
      PUSH_DELIVERY_STARTED_AT: '2026-12-28T04:00:00.001Z',
    };
    await adjust(auto, allScope);
    expect(appEnvironment(automationApp, (await checkTrial(path)).get(auto), {})).toMatchObject(allScope);
    for (const bad of [
      { PUSH_DELIVERY_STARTED_AT: '' },
      { PUSH_DELIVERY_STARTED_AT: '2026-12-28T03:00:00' },
      { PUSH_DELIVERY_STARTED_AT: '2026-02-30T03:00:00Z' },
      { PUSH_TRIAL_STARTED_AT: trialScope.PUSH_TRIAL_STARTED_AT },
      { PUSH_TRIAL_USER_ID: trialScope.PUSH_TRIAL_USER_ID },
    ]) {
      await adjust(auto, { ...allScope, ...bad });
      await expect(checkTrial(path)).rejects.toThrow('INVALID_PUSH_DELIVERY_SCOPE');
    }
    await adjust(auto, trialScope);
    for (const bad of [
      { ADMIN_MINIO_METRICS_URL: metrics.ADMIN_MINIO_METRICS_URL.replace('9000', '9001') },
      { ADMIN_MINIO_METRICS_URL: metrics.ADMIN_MINIO_METRICS_URL.replace('127.0.0.1', 'other.invalid') },
      { ADMIN_MINIO_METRICS_TOKEN: '' },
    ]) {
      await adjust(auto, { ...metrics, ...bad });
      await expect(checkTrial(path)).rejects.toThrow('INVALID_ADMIN_MINIO_METRICS');
    }
    await writeFile(automationFile, beforeTrial);
    await adjust('identity-service', { IDENTITY_REGISTRATION_MODE: 'public' });
    await adjust('finance-service', { PAYOS_MODE: 'live' });
    await expect(checkTrial(path)).rejects.toThrow('PAYOS_CLIENT_ID');
    await adjust('finance-service', {
      PAYOS_CLIENT_ID: 'unit-client', PAYOS_API_KEY: 'unit-api-key', PAYOS_CHECKSUM_KEY: 'unit-checksum-key',
      PAYOS_BANK_CODE: 'MB', PAYOS_ACCOUNT_NUMBER: '123456789',
    });
    await expect(checkTrial(path)).rejects.toThrow('PAYMENTS_REQUIRE_FINANCE_OUTBOX');
    await adjust('finance-service', { FINANCE_OUTBOX_ENABLED: 'true' });
    await expect(checkTrial(path)).rejects.toThrow('FINANCE_OUTBOX_PAIR_MISMATCH');
    await adjust('api-gateway', { BANK_WEBHOOK_SEPAY_SECRET: 'h'.repeat(32) });
    await adjust('automation-service', {
      AUTOMATION_FINANCE_NOTIFICATION_ENABLED: 'true', AUTOMATION_DRESSCODE_NOTIFICATION_ENABLED: 'true',
      PRICE_WATCH_WORKER_ENABLED: 'true',
    });
    await expect(checkTrial(path)).rejects.toThrow('PRICE_WATCH_PROVIDER');
    await adjust('automation-service', { SEARCHAPI_API_KEY: 'unit-search' });
    await expect(checkTrial(path)).resolves.toBeInstanceOf(Map);
    const byPort = new Map<string, string>();
    for (const app of apps) {
      const values = initial.get(app.name);
      byPort.set(values[app.portKey], app.name);
      expect(() => appEnvironment(app, values)).not.toThrow();
    }
    const request = vi.fn(async (input: string) =>
      Response.json({ status: 'ok', service: byPort.get(new URL(input).port) }));
    vi.stubGlobal('fetch', request);
    await main(['health']);
    expect(request).toHaveBeenCalledTimes(14);
    request.mockResolvedValueOnce(Response.json({ status: 'ok', service: 'other-service' }));
    await expect(main(['health'])).rejects.toThrow('HEALTH_FAILED:api-gateway:live');
    for (const [app, key, bad, error] of [
      ['api-gateway', 'BANK_WEBHOOK_SEPAY_API_KEY', 's'.repeat(32), 'BANK_WEBHOOK_SEPAY'],
      ['identity-service', 'IDENTITY_REGISTRATION_MODE', 'auto', 'IDENTITY_REGISTRATION_MODE'],
      ['identity-service', 'IDENTITY_ACCESS_PUBLIC_KEY', 'corrupt', 'IDENTITY_SIGNING_KEY_PAIR'],
      ['identity-service', 'WOLFARI_DEPLOYMENT_PROFILE', 'single-host-trial', 'PROFILE_MISMATCH'],
      ['finance-service', 'MOMO_SANDBOX_MODE', 'remote', 'FINANCE_FEATURE_FLAGS'],
      ['finance-service', 'PAYOS_MODE', 'mock', 'FINANCE_FEATURE_FLAGS'],
      ['automation-service', 'SMTP_HOST', 'localhost', 'SMTP_HOST'],
      ['automation-service', 'SMTP_HOST', '127.0.0.1', 'SMTP_HOST'],
      ['automation-service', 'SMTP_HOST', 'smtp://smtp.example.com', 'SMTP_HOST'],
      ['automation-service', 'SMTP_HOST', 'smtp.example.com:587', 'SMTP_HOST'],
      ['automation-service', 'SMTP_USER', '', 'SMTP_USER'],
      ['automation-service', 'SMTP_USER', 'apikey', 'SMTP_RESEND_CREDENTIALS'],
      ['automation-service', 'SMTP_PASSWORD', 'change-me', 'SMTP_PASSWORD'],
      ['automation-service', 'SMTP_SECURE', 'false', 'SMTP_TLS_AUTH'],
      ['automation-service', 'PRICE_WATCH_PROVIDER', 'MOCK_FLIGHT', 'PRICE_WATCH_PROVIDER'],
      ['travel-intelligence-service', 'GATEWAY_TRAVEL_SECRET', '', 'GATEWAY_TRAVEL_SECRET'],
      ['travel-intelligence-service', 'TRAVEL_WEATHER_MOCK', 'true', 'TRAVEL_FIXTURES'],
      ['travel-intelligence-service', 'OSRM_URL', 'https://routing.example.org', 'OSRM_URL'],
      ['travel-intelligence-service', 'OSRM_WALKING_URL', 'http://127.0.0.1:5001/', 'OSRM_WALKING_URL'],
      ['travel-intelligence-service', 'DSS_CAPABILITIES_ENABLED', 'true', 'DSS_BOUNDARY_DIR'],
    ] as const) {
      const file = join(path, 'apps', app, '.env');
      const before = await readFile(file, 'utf8');
      await adjust(app, { [key]: bad });
      await expect(checkTrial(path)).rejects.toThrow(error);
      await writeFile(file, before);
    }
    await adjust('automation-service', {
      SMTP_HOST: 'mail.example.org', SMTP_PORT: '587', SMTP_SECURE: 'false', SMTP_REQUIRE_TLS: 'true',
      SMTP_USER: 'unit-smtp', SMTP_PASSWORD: 'unit-password',
    });
    await expect(checkTrial(path)).resolves.toBeInstanceOf(Map);
    await adjust('automation-service', { SMTP_REQUIRE_TLS: 'false' });
    await expect(checkTrial(path)).rejects.toThrow('SMTP_TLS_AUTH');
  }, 20_000);
  it('generates isolated secrets, refuses overwrites and fails until operator input', async () => {
    const temp = await mkdtemp(join(tmpdir(), 'wolfari-trial-test-'));
    scratch.push(temp);
    const path = join(temp, 'config');
    await initTrial(path);
    await expect(initTrial(path)).rejects.toThrow('NEW_DIRECTORY');
    await expect(checkTrial(path)).rejects.toThrow();
    const identityPath = join(path, 'apps/identity-service/.env');
    const automationPath = join(path, 'apps/automation-service/.env');
    await writeFile(
      identityPath,
      (await readFile(identityPath, 'utf8')).replace(
        'IDENTITY_REGISTRATION_ALLOWLIST=""',
        'IDENTITY_REGISTRATION_ALLOWLIST="tester@example.com"',
      ),
    );
    await writeFile(
      automationPath,
      (await readFile(automationPath, 'utf8'))
        .replace('SMTP_HOST=""', 'SMTP_HOST="smtp.example.com"')
        .replace('SMTP_USER=""', 'SMTP_USER="test-login"')
        .replace('SMTP_PASSWORD=""', 'SMTP_PASSWORD="test-only"'),
    );
    const configs = await checkTrial(path);
    expect(() => confirmStorage(configs, ['PROVISION_PRODUCTION_STORAGE'])).toThrow('CONFIRMATION_REQUIRED');
    expect(() => confirmStorage(configs, ['PROVISION_TRIAL_STORAGE'])).not.toThrow();
    expect(configs.size).toBe(7);
    const beforeProvider = await readFile(automationPath, 'utf8');
    expect(configs.get('automation-service').AUTOMATION_DRESSCODE_NOTIFICATION_ENABLED).toBe(
      'false',
    );
    await writeFile(
      automationPath,
      beforeProvider.replace(
        'AUTOMATION_DRESSCODE_NOTIFICATION_ENABLED="false"',
        'AUTOMATION_DRESSCODE_NOTIFICATION_ENABLED="true"',
      ),
    );
    await expect(checkTrial(path)).rejects.toThrow('AUTOMATION_DRESSCODE_NOTIFICATION_ENABLED');
    const enabledProvider = beforeProvider.replace(
      'PRICE_WATCH_WORKER_ENABLED="false"',
      'PRICE_WATCH_WORKER_ENABLED="true"',
    );
    await writeFile(automationPath, enabledProvider);
    await expect(checkTrial(path)).rejects.toThrow('PRICE_WATCH_PROVIDER');
    const validProvider = enabledProvider
      .replace('TRAVELPAYOUTS_TOKEN=""', 'TRAVELPAYOUTS_TOKEN="unit-only-token"')
      .replace('TRAVELPAYOUTS_VND_VERIFIED="false"', 'TRAVELPAYOUTS_VND_VERIFIED="true"');
    await writeFile(automationPath, validProvider);
    await expect(checkTrial(path)).resolves.toBeInstanceOf(Map);
    await writeFile(
      automationPath,
      validProvider.replace(
        'PRICE_WATCH_PROVIDER="TRAVELPAYOUTS_CACHE"',
        'PRICE_WATCH_PROVIDER="MOCK_FLIGHT"',
      ),
    );
    await expect(checkTrial(path)).rejects.toThrow('PRICE_WATCH_PROVIDER');
    await writeFile(automationPath, beforeProvider);
    expect(configs.get('identity-service').MINIO_ACCESS_KEY).toBe('wolfari_identity');
    const rootEnv = await readFile(join(path, '.env'), 'utf8');
    expect(rootEnv).not.toContain('IDENTITY_ACCESS_PRIVATE_KEY');
    expect(rootEnv).not.toContain('GATEWAY_IDENTITY_SECRET');
    await rename(join(path, '.env'), join(path, '.env.private'));
    expect((await readTrialApp(path, { name: 'identity-service' })).NODE_ENV).toBe('production');
    await rename(join(path, '.env.private'), join(path, '.env'));
    const args = composeArgs(path, ['config', '--quiet']);
    expect(args).toContain('wolfari-trial');
    expect(args).toContain('--env-file');
    const financePath = join(path, 'apps/finance-service/.env');
    const finance = await readFile(financePath, 'utf8');
    await writeFile(financePath, finance.replace('127.0.0.1:9000', '127.0.0.1:9002'));
    await expect(checkTrial(path)).rejects.toThrow('STORAGE_PORT_MISMATCH');
    await writeFile(financePath, finance);
    const gatewayPath = join(path, 'apps/api-gateway/.env');
    await writeFile(
      gatewayPath,
      (await readFile(gatewayPath, 'utf8')).replace('127.0.0.1:3201', '127.0.0.1:3299'),
    );
    await expect(checkTrial(path)).rejects.toThrow('GRPC_PORT_MISMATCH');
  });
  it('rejects relative configuration directories', () =>
    expect(() => configDirectory('relative')).toThrow());
});
