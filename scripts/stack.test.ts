import { describe, expect, it } from 'vitest';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { isInternalGrpcTarget, isInternalHttpUrl } from '../packages/common/src/internal-network';
import { apps, readEnv, root, services } from './config.mjs';
import { appOverrides as demoOverrides } from './demo-config.mjs';
import {
  composeArgs,
  composeFile,
  webComposeFile,
  osrmComposeFile,
  containerEnv,
  downArgs,
  initStack,
  infrastructureEnvFiles,
  postgresPortFile,
  stackAppOverrides,
  upArgs,
  webOriginFrom,
} from './stack.mjs';

// Checkouts may use CRLF; the assertions below only care about YAML structure.
const readText = async (path: string) => (await readFile(path, 'utf8')).replace(/\r\n/g, '\n');
const composeText = () => readText(composeFile);
const imagesOf = (text: string, names: string[]) =>
  Object.fromEntries(
    names.map((name) => [
      name,
      new RegExp(`\\n  ${name}:\\n(?:    .*\\n)*?    image: (\\S+)`).exec(text)?.[1],
    ]),
  );
/** Body text of each two-space-indented key (services, networks and volumes), by name. */
const serviceBlocks = (text: string) => {
  const blocks: Record<string, string> = {};
  let current: string | undefined;
  for (const line of text.split('\n')) {
    const start = /^ {2}([a-z0-9_-]+):$/.exec(line);
    if (start) blocks[(current = start[1]!)] = '';
    else if (current && (/^ {4}/.test(line) || !line.trim())) blocks[current] += `${line}\n`;
    else current = undefined;
  }
  return blocks;
};
/** Body of the x-app anchor and of every service that merges it, all indented by four spaces. */
const appBlocks = (text: string) => {
  const anchor = /\nx-app: &app\n((?: {2}.*\n)+)/.exec(text)?.[1] ?? '';
  const blocks: Record<string, string> = { 'x-app': anchor.replace(/^/gm, '  ') };
  for (const [name, block] of Object.entries(serviceBlocks(text)))
    if (/^ {4}<<: \*app\n/.test(block)) blocks[name] = block;
  return blocks;
};
/** Keys set directly on each app (or on the anchor every app merges), with unquoted values. */
const appSettings = (text: string) =>
  Object.entries(appBlocks(text)).flatMap(([app, block]) =>
    [...block.matchAll(/^ {4}(["']?)([a-z_]+)\1[ \t]*:(.*)$/gm)].map((match) => ({
      app,
      key: match[2]!,
      value: match[3]!
        .replace(/\s+#.*$/, '')
        .trim()
        .replace(/^(["'])(.*)\1$/, '$2'),
    })),
  );
/** Argument of the last USER instruction in a Dockerfile stage. */
const lastUserOf = (dockerfile: string, stage: string) => {
  let current: string | undefined;
  let user: string | undefined;
  for (const line of dockerfile.split('\n')) {
    const from = /^\s*FROM\s+(?:--\S+\s+)*\S+(?:\s+AS\s+(\S+))?\s*$/i.exec(line);
    if (from) current = from[1]?.toLowerCase();
    const set = /^\s*USER\s+(\S+)\s*$/i.exec(line);
    if (set && current === stage) user = set[1];
  }
  return user;
};
const infrastructure = ['postgres', 'rabbitmq', 'minio', 'mailpit'];
const businessServices = apps
  .filter((app: { service?: string }) => app.service)
  .map((app: { name: string }) => app.name);

describe('stack app configuration', () => {
  const flags = [
    ['trip-workspace-service', 'TRIP_OUTBOX_ENABLED'],
    ['trip-workspace-service', 'TRIP_MEMBERSHIP_LIFECYCLE_ENABLED'],
    ['finance-service', 'FINANCE_OUTBOX_ENABLED'],
    ['finance-service', 'MOMO_SANDBOX_MODE'],
    ['automation-service', 'AUTOMATION_FINANCE_NOTIFICATION_ENABLED'],
    ['automation-service', 'PRICE_WATCH_WORKER_ENABLED'],
  ] as const;

  it('turns on the same feature flags as the demo profile', () => {
    const stack = stackAppOverrides();
    const demo = demoOverrides();
    for (const [app, key] of flags) expect(stack[app][key]).toBe(demo[app][key]);
  });

  it('never runs a stack app in production mode', () => {
    for (const app of apps) expect(stackAppOverrides()[app.name].NODE_ENV).toBe('development');
  });

  it('points browser-facing links at the configured web origin', () => {
    const stack = stackAppOverrides('http://localhost:4173');
    expect(stack['api-gateway'].WEB_ORIGIN).toBe('http://localhost:4173');
    expect(stack['identity-service'].IDENTITY_LINK_BASE_URL).toBe('http://localhost:4173');
    expect(stack['trip-workspace-service'].TRIP_INVITATION_LINK_BASE_URL).toBe(
      'http://localhost:4173',
    );
  });

  it('accepts only a bare http(s) origin', () => {
    expect(webOriginFrom(undefined)).toBe('http://127.0.0.1:5173');
    expect(webOriginFrom(' https://demo.example.com ')).toBe('https://demo.example.com');
    for (const bad of ['ftp://x.test', 'http://x.test/path', 'not a url', 'http://x.test/'])
      expect(() => webOriginFrom(bad)).toThrow('STACK_WEB_ORIGIN');
  });

  it('gives each infrastructure container only its own credentials', () => {
    const env = {
      POSTGRES_USER: 'admin',
      POSTGRES_PASSWORD: 'p',
      RABBITMQ_DEFAULT_USER: 'r',
      RABBITMQ_DEFAULT_PASS: 'rp',
      MINIO_ROOT_USER: 'm',
      MINIO_ROOT_PASSWORD: 'mp',
      GATEWAY_CSRF_KEY: 'never-shared',
      ...Object.fromEntries(
        services.flatMap((s: string) => [
          [`${s.toUpperCase()}_DB_USER`, `${s}_app`],
          [`${s.toUpperCase()}_DB_PASSWORD`, `${s}-pw`],
        ]),
      ),
    };
    const files = infrastructureEnvFiles(env);
    expect(Object.keys(files['rabbitmq.env'])).toEqual([
      'RABBITMQ_DEFAULT_USER',
      'RABBITMQ_DEFAULT_PASS',
    ]);
    expect(Object.keys(files['minio.env'])).toEqual(['MINIO_ROOT_USER', 'MINIO_ROOT_PASSWORD']);
    expect(Object.keys(files['postgres.env'])).toHaveLength(3 + services.length * 2);
    expect(JSON.stringify(files)).not.toContain('never-shared');
  });

  it('moves every internal address to the container that serves it, and nothing else', () => {
    expect(
      containerEnv({
        DATABASE_URL: 'postgresql://trip_app:pw@127.0.0.1:5432/trip_db',
        RABBITMQ_URL: 'amqp://broker:secret@127.0.0.1:5672',
        MINIO_ENDPOINT: '127.0.0.1:9000',
        SMTP_HOST: '127.0.0.1',
        IDENTITY_GRPC_TARGET: '127.0.0.1:3201',
        TRAVEL_GRPC_TARGET: '127.0.0.1:3203',
        FINANCE_HTTP_URL: 'http://127.0.0.1:3104',
        // Browser-facing origins, external services and non-loopback values stay as they are.
        WEB_ORIGIN: 'http://127.0.0.1:5173',
        IDENTITY_LINK_BASE_URL: 'http://127.0.0.1:5173',
        TRIP_INVITATION_LINK_BASE_URL: 'http://127.0.0.1:5173',
        OSRM_URL: 'http://127.0.0.1:5001',
        TRIP_GRPC_TARGET: '10.0.0.7:3202',
        AUTOMATION_HTTP_URL: 'http://automation.example.test:3105',
      }),
    ).toEqual({
      WOLFARI_INTERNAL_NETWORK: 'container',
      DATABASE_URL: 'postgresql://trip_app:pw@postgres:5432/trip_db',
      RABBITMQ_URL: 'amqp://broker:secret@rabbitmq:5672',
      MINIO_ENDPOINT: 'minio:9000',
      SMTP_HOST: 'mailpit',
      IDENTITY_GRPC_TARGET: 'identity-service:3201',
      TRAVEL_GRPC_TARGET: 'travel-intelligence-service:3203',
      FINANCE_HTTP_URL: 'http://finance-service:3104',
    });
    expect(containerEnv({})).toEqual({ WOLFARI_INTERNAL_NETWORK: 'container' });
  });

  it('writes app, infrastructure and migration env files that agree with each other', async () => {
    const target = await mkdtemp(resolve(tmpdir(), 'wolfari-stack-'));
    try {
      await initStack({ target, webOrigin: 'http://127.0.0.1:5173' });
      const rootEnv = await readEnv(resolve(target, '.env'));
      const postgres = await readEnv(resolve(target, 'postgres.env'));
      const migrate = await readEnv(resolve(target, 'migrate.env'));
      const blocks = serviceBlocks(await composeText());
      expect(postgres.POSTGRES_PASSWORD).toBe(rootEnv.POSTGRES_PASSWORD);
      for (const app of apps) {
        const dir = resolve(target, 'apps', app.name);
        const values = await readEnv(resolve(dir, '.env'));
        const overlay = await readEnv(resolve(dir, 'container.env'));
        expect(values.WOLFARI_ISOLATED_ENV).toBe('1');
        expect(overlay.WOLFARI_INTERNAL_NETWORK).toBe('container');
        for (const [key, value] of Object.entries(overlay)) {
          // Every moved address names a compose service, which is what Docker DNS resolves.
          if (key.endsWith('_GRPC_TARGET') || key === 'MINIO_ENDPOINT')
            expect(blocks[value.split(':')[0]!], `${app.name} ${key}`).toBeDefined();
          // The apps accept these addresses in container mode only.
          if (key.endsWith('_GRPC_TARGET')) {
            expect(isInternalGrpcTarget(value, 'container'), `${app.name} ${key}`).toBe(true);
            expect(isInternalGrpcTarget(value, 'loopback'), `${app.name} ${key}`).toBe(false);
          }
          if (key.endsWith('_HTTP_URL')) {
            expect(isInternalHttpUrl(value, 'container'), `${app.name} ${key}`).toBe(true);
            expect(isInternalHttpUrl(value, 'loopback'), `${app.name} ${key}`).toBe(false);
          }
        }
        if (!app.service) continue;
        // .env keeps the loopback address that `pnpm env:init` checks on every rerun.
        const local = new URL(values.DATABASE_URL);
        const container = new URL(overlay.DATABASE_URL);
        expect(local.host).toBe('127.0.0.1:5432');
        expect(container.host).toBe('postgres:5432');
        expect([container.username, container.password, container.pathname]).toEqual([
          local.username,
          local.password,
          local.pathname,
        ]);
        expect(migrate[`${app.service.toUpperCase()}_DATABASE_URL`]).toBe(overlay.DATABASE_URL);
      }
      const gateway = await readEnv(resolve(target, 'apps/api-gateway/container.env'));
      expect(gateway.TRIP_GRPC_TARGET).toBe('trip-workspace-service:3202');
      expect(gateway.IDENTITY_HTTP_URL).toBe('http://identity-service:3101');
      expect(gateway.WEB_ORIGIN).toBeUndefined();
      const automation = await readEnv(resolve(target, 'apps/automation-service/container.env'));
      expect(automation.SMTP_HOST).toBe('mailpit');
      const finance = await readEnv(resolve(target, 'apps/finance-service/.env'));
      expect(finance.FINANCE_OUTBOX_ENABLED).toBe('true');
      // A rerun keeps the generated secrets.
      await initStack({ target, webOrigin: 'http://127.0.0.1:5173' });
      expect((await readEnv(resolve(target, '.env'))).POSTGRES_PASSWORD).toBe(
        rootEnv.POSTGRES_PASSWORD,
      );
    } finally {
      await rm(target, { recursive: true, force: true });
    }
  });
});

describe('local web and routing overlays', () => {
  it('keeps both overlays opt-in and separate from the PostgreSQL port', () => {
    const args = composeArgs(['ps'], { STACK_WEB_APPS: '1', STACK_OSRM: '1' });
    expect(args.slice(-5)).toEqual(['-f', webComposeFile, '-f', osrmComposeFile, 'ps']);
    expect(args).not.toContain(postgresPortFile);
    expect(composeArgs(['ps'], {})).not.toContain(webComposeFile);
    expect(composeArgs(['ps'], {})).not.toContain(osrmComposeFile);
  });
  it('serves both browser builds read-only on loopback and scopes admin access', async () => {
    const web = await readText(webComposeFile);
    expect(web).toContain('ADMIN_WEB_ORIGIN: http://localhost:5174');
    expect(web).toContain('GATEWAY_ADMIN_ENABLED: "true"');
    expect(web).toContain('../web-admin/dist:/srv/admin:ro');
    expect(web).toContain('../Wolfari-web-new/dist:/srv/web:ro');
    for (const port of [5173, 5174]) expect(web).toContain('127.0.0.1:' + port + ':' + port);
    const osrm = await readText(osrmComposeFile);
    expect(osrm).toContain('OSRM_URL: http://osrm:5000');
    expect(osrm).toContain('./.local/osrm:/data:ro');
    const caddy = await readText(resolve(root, 'infrastructure/stack/Caddyfile'));
    expect(caddy).toMatch(/:5173 \{[\s\S]*handle \/api\/v1\/admin\/\* \{\s*respond 404/);
    expect(caddy).toMatch(/:5174 \{[\s\S]*@console path [^\n]*\/api\/v1\/admin\/\*/);
  });
});

describe('compose.stack.yml', () => {
  it('runs every backend app in its own container with its own env files and image', async () => {
    const blocks = serviceBlocks(await composeText());
    for (const app of apps) {
      const block = blocks[app.name];
      expect(block, app.name).toBeDefined();
      // The x-app anchor carries the networks, DNS, restart and health settings.
      expect(block).toMatch(/^ {4}<<: \*app\n/);
      expect(block).toContain(`args: { APP: ${app.name} }`);
      // container.env comes last, so its container addresses override the loopback ones.
      expect(block).toContain(
        `env_file:\n      - .local/stack/apps/${app.name}/.env\n      - .local/stack/apps/${app.name}/container.env\n`,
      );
      expect(block).toContain(`image: wolfari-stack/${app.name}:local`);
    }
  });

  it('keeps infrastructure images identical to the development compose file', async () => {
    const development = await readText(resolve(root, 'infrastructure/docker-compose.yml'));
    const stack = imagesOf(await composeText(), infrastructure);
    expect(stack).toEqual(imagesOf(development, infrastructure));
    for (const name of infrastructure) expect(stack[name]).toBeTruthy();
  });

  it('gives every container its own network address instead of a shared namespace', async () => {
    const text = await composeText();
    expect(text).not.toMatch(/^\s*network_mode:/m);
    expect(serviceBlocks(text).net).toBeUndefined();
    expect(text).toMatch(/\nnetworks:\n {2}services:\n {2}data:\n/);
  });

  it('keeps the Gateway off the data network', async () => {
    const text = await composeText();
    const blocks = serviceBlocks(text);
    const networksOf = (name: string) =>
      /\n {4}networks: \[([a-z, ]+)\]\n/.exec(`\n${blocks[name]}`)?.[1];
    // Business services inherit both networks from the x-app anchor.
    expect(text).toMatch(/\nx-app: &app\n(?: {2}.*\n)*? {2}networks: \[services, data\]\n/);
    for (const name of businessServices) expect(networksOf(name), name).toBeUndefined();
    expect(networksOf('api-gateway')).toBe('services');
    expect(networksOf('export-worker')).toBe('services');
    for (const name of [...infrastructure, 'migrate']) expect(networksOf(name), name).toBe('data');
  });

  it('publishes only the Gateway and infrastructure consoles, only on 127.0.0.1', async () => {
    const text = await composeText();
    const blocks = serviceBlocks(text);
    // Any `ports` key counts, quoted or not, whatever the syntax of its entries.
    const published = Object.keys(blocks).filter((name) =>
      /\n {4}(["']?)ports\1:/.test(`\n${blocks[name]}`),
    );
    expect(published.sort()).toEqual(['api-gateway', 'mailpit', 'minio', 'rabbitmq']);
    // No other `ports` key anywhere, e.g. in the x-app anchor that every app merges.
    expect(text.match(/^[ \t]*(["']?)ports\1[ \t]*:/gm)).toHaveLength(published.length);
    // Exactly one entry each, the console port: AMQP, the MinIO API and SMTP stay unpublished.
    const entries: Record<string, string> = {
      'api-gateway': '"127.0.0.1:${STACK_GATEWAY_PORT:-3000}:3000"',
      mailpit: '"127.0.0.1:${STACK_MAILPIT_UI_PORT:-38025}:8025"',
      minio: '"127.0.0.1:${STACK_MINIO_CONSOLE_PORT:-39001}:9001"',
      rabbitmq: '"127.0.0.1:${STACK_RABBITMQ_UI_PORT:-35672}:15672"',
    };
    for (const name of published) {
      const block = /\n {4}ports:\n((?: {6}.*\n)+)/.exec(`\n${blocks[name]}`)?.[1];
      expect(block, name).toBe(`      - ${entries[name]}\n`);
    }
  });

  it('publishes PostgreSQL only when STACK_POSTGRES_PORT asks for it', async () => {
    // Docker lets every container reach a published port, the Gateway included.
    expect(await readText(postgresPortFile)).toMatch(
      /\nservices:\n {2}postgres:\n {4}ports:\n {6}- "127\.0\.0\.1:\$\{STACK_POSTGRES_PORT:\?[^}]+\}:5432"\n$/,
    );
    expect(composeArgs(['ps'], {})).toEqual([
      'compose',
      '--project-name',
      'wolfari-stack',
      '-f',
      composeFile,
      'ps',
    ]);
    expect(composeArgs(['ps'], { STACK_POSTGRES_PORT: '35432' })).toEqual([
      'compose',
      '--project-name',
      'wolfari-stack',
      '-f',
      composeFile,
      '-f',
      postgresPortFile,
      'ps',
    ]);
  });

  it('removes containers of earlier stack layouts on up and down', () => {
    expect(upArgs).toContain('--remove-orphans');
    expect(downArgs).toEqual(['down', '--remove-orphans']);
  });

  it('keeps the RabbitMQ node, and its queued messages, when the container is recreated', async () => {
    expect(serviceBlocks(await composeText()).rabbitmq).toMatch(
      /(?:^|\n) {4}hostname: wolfari-stack\n/,
    );
  });

  it('keeps missing service names from being looked up off the machine', async () => {
    // Docker DNS forwards names it does not know, so a stopped service must not resolve elsewhere.
    const text = await composeText();
    const dns = ['dns_search: "."', 'dns_opt: ["ndots:1"]'];
    const anchor = /\nx-app: &app\n((?: {2}.*\n)+)/.exec(text)?.[1] ?? '';
    for (const line of dns) expect(anchor).toContain(`\n  ${line}\n`);
    for (const line of dns) expect(serviceBlocks(text).migrate).toContain(`\n    ${line}\n`);
    // No app overrides what it merges from the anchor.
    expect(text.match(/^[ \t]*(["']?)dns_(?:search|opt)\1[ \t]*:/gm)).toHaveLength(4);
  });

  it('accepts exactly the business services as internal targets in container mode', async () => {
    const blocks = serviceBlocks(await composeText());
    const containers = Object.keys(blocks).filter((name) =>
      /(?:^|\n) {4}image: /.test(blocks[name]!),
    );
    expect(containers).toEqual(
      expect.arrayContaining([...infrastructure, 'migrate', 'api-gateway']),
    );
    for (const name of containers) {
      const internal = businessServices.includes(name);
      expect(isInternalGrpcTarget(`${name}:3201`, 'container'), name).toBe(internal);
      expect(isInternalHttpUrl(`http://${name}:3101`, 'container'), name).toBe(internal);
    }
  });

  it('F1: runs every app as the unprivileged node user', async () => {
    const dockerfile = await readText(resolve(root, 'infrastructure/stack/Dockerfile'));
    // Every app image comes from the service stage; its last USER is the one the app runs as.
    expect(lastUserOf(dockerfile, 'service')).toBe('node');
    const text = await composeText();
    expect(Object.keys(appBlocks(text))).toEqual(
      expect.arrayContaining(['x-app', ...apps.map((app: { name: string }) => app.name)]),
    );
    // Compose `user:` would override the image user.
    expect(appSettings(text).filter(({ key }) => key === 'user')).toEqual([]);
  });

  it('F2: gives no app extra privileges or a host or shared namespace', async () => {
    const forbidden = ['privileged', 'cap_add', 'pid', 'ipc', 'userns_mode'];
    const text = await composeText();
    expect(Object.keys(appBlocks(text))).toEqual(
      expect.arrayContaining(['x-app', ...apps.map((app: { name: string }) => app.name)]),
    );
    // cap_drop, security_opt and network_mode: none only take privileges away, so they stay allowed.
    const granted = appSettings(text).filter(
      ({ key, value }) =>
        forbidden.includes(key) ||
        (key === 'network_mode' && /^(?:host$|container:|service:)/.test(value)),
    );
    expect(granted).toEqual([]);
  });
});
