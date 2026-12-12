import { describe, expect, it } from 'vitest';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { connect, createServer, type AddressInfo, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { apps, readEnv, root, services } from './config.mjs';
import { appOverrides as demoOverrides } from './demo-config.mjs';
import {
  composeFile,
  initStack,
  infrastructureEnvFiles,
  stackAppOverrides,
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
/** Body text of each two-space-indented key (services and volumes), by name. */
const serviceBlocks = (text: string) => {
  const blocks: Record<string, string> = {};
  let current: string | undefined;
  for (const line of text.split('\n')) {
    const start = /^ {2}([a-z-]+):$/.exec(line);
    if (start) blocks[(current = start[1]!)] = '';
    else if (current && (/^ {4}/.test(line) || !line.trim())) blocks[current] += `${line}\n`;
    else current = undefined;
  }
  return blocks;
};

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

  it('writes app, infrastructure and migration env files that agree with each other', async () => {
    const target = await mkdtemp(resolve(tmpdir(), 'wolfari-stack-'));
    try {
      await initStack({ target, webOrigin: 'http://127.0.0.1:5173' });
      const rootEnv = await readEnv(resolve(target, '.env'));
      const postgres = await readEnv(resolve(target, 'postgres.env'));
      const migrate = await readEnv(resolve(target, 'migrate.env'));
      expect(postgres.POSTGRES_PASSWORD).toBe(rootEnv.POSTGRES_PASSWORD);
      for (const service of services) {
        const app = await readEnv(
          resolve(
            target,
            'apps',
            apps.find((a: { service?: string }) => a.service === service)!.name,
            '.env',
          ),
        );
        expect(migrate[`${service.toUpperCase()}_DATABASE_URL`]).toBe(app.DATABASE_URL);
        expect(new URL(app.DATABASE_URL).host).toBe('127.0.0.1:5432');
        expect(app.WOLFARI_ISOLATED_ENV).toBe('1');
      }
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

describe('compose.stack.yml', () => {
  it('runs every backend app in its own container with its own env file and image', async () => {
    const blocks = serviceBlocks(await composeText());
    for (const app of apps) {
      const block = blocks[app.name];
      expect(block, app.name).toBeDefined();
      expect(block).toContain(`args: { APP: ${app.name} }`);
      expect(block).toContain(`env_file: .local/stack/apps/${app.name}/.env`);
      expect(block).toContain(`image: wolfari-stack/${app.name}:local`);
    }
  });

  it('keeps infrastructure images identical to the development compose file', async () => {
    const infra = ['postgres', 'rabbitmq', 'minio', 'mailpit'];
    const development = await readText(resolve(root, 'infrastructure/docker-compose.yml'));
    const stack = imagesOf(await composeText(), infra);
    expect(stack).toEqual(imagesOf(development, infra));
    for (const name of infra) expect(stack[name]).toBeTruthy();
  });

  it('publishes ports only from the network owner and only on 127.0.0.1', async () => {
    const blocks = serviceBlocks(await composeText());
    for (const [name, block] of Object.entries(blocks)) {
      if (name === 'net') {
        const ports = [...block.matchAll(/- "([^"]+)"/g)].map((match) => match[1]);
        expect(ports.length).toBeGreaterThan(0);
        for (const port of ports) expect(port).toMatch(/^127\.0\.0\.1:/);
      } else if (!name.startsWith('x-') && block.includes('image:')) {
        expect(block, name).not.toMatch(/\n {4}ports:/);
      }
    }
  });

  it('publishes the gateway through the ingress, since apps only bind loopback', async () => {
    const net = serviceBlocks(await composeText()).net!;
    expect(net).toContain('"127.0.0.1:${STACK_GATEWAY_PORT:-3000}:3080"');
    expect(net).toContain('command: ["node", "/stack/ingress.mjs"]');
    expect(net).toContain('./infrastructure/stack/ingress.mjs:/stack/ingress.mjs:ro');
  });
});

describe('infrastructure/stack/ingress.mjs', () => {
  it('forwards connections to the gateway port on 127.0.0.1', async () => {
    // Stopping the ingress may reset either side of the proxied connection; ignore those resets.
    const gateway = createServer((socket) => {
      socket.on('error', () => {});
      socket.end('from-gateway');
    }).listen(0, '127.0.0.1');
    await once(gateway, 'listening');
    const child = spawn(process.execPath, [resolve(root, 'infrastructure/stack/ingress.mjs')], {
      env: {
        ...process.env,
        INGRESS_HOST: '127.0.0.1',
        INGRESS_PORT: '0',
        GATEWAY_PORT: String((gateway.address() as AddressInfo).port),
      },
      stdio: ['ignore', 'pipe', 'inherit'],
    });
    let client: Socket | undefined;
    try {
      const [line] = await once(child.stdout!, 'data');
      const port = Number(/:(\d+) ->/.exec(String(line))?.[1]);
      expect(port).toBeGreaterThan(0);
      client = connect(port, '127.0.0.1');
      client.on('error', () => {});
      let received = '';
      client.on('data', (chunk) => (received += chunk));
      await once(client, 'end');
      expect(received).toBe('from-gateway');
    } finally {
      client?.destroy();
      if (child.exitCode === null) {
        const exited = once(child, 'exit');
        child.kill();
        await exited;
      }
      gateway.close();
    }
  });
});
