import assert from 'node:assert/strict';
import test from 'node:test';
import { monitor } from './public-monitor.mjs';

const now = Date.UTC(2026, 0, 1);
const day = 86400000;
const js = '/assets/index-abc123.js';
const page = {
  status: 200,
  type: 'text/html',
  body: '<script type="module" src="' + js + '"></script>',
};
const fixture = {
  '/': page,
  '/app': page,
  [js]: { status: 200, type: 'text/javascript', body: 'const ready = true;' },
  '/api/v1/auth/csrf': {
    status: 401,
    type: 'application/json',
    body: '{"error":{"code":"UNAUTHENTICATED"}}',
  },
  '/health': { status: 404 },
  '/internal': { status: 404 },
};

async function run(overrides = {}) {
  const calls = [];
  let waits = 0;
  const result = await monitor({
    read: async (path) => {
      calls.push(path);
      if (overrides[path] instanceof Error) throw overrides[path];
      return { trusted: true, expires: now + 40 * day, ...fixture[path], ...overrides[path] };
    },
    now: () => now,
    delay: async (ms) => {
      assert.equal(ms, 3000);
      waits++;
    },
  });
  assert.equal(waits, result.attempt - 1);
  return { calls, result };
}

test('probe only the six documented resources on a healthy site', async () => {
  const { calls, result } = await run();
  assert.deepEqual(result, { ok: true, attempt: 1 });
  assert.deepEqual(calls, Object.keys(fixture));
});

test('retry one transient failure, without logging network errors', async () => {
  let first = true;
  const result = await monitor({
    read: async (path) => {
      if (first) {
        first = false;
        throw new Error('private network details');
      }
      return { trusted: true, expires: now + 14 * day, ...fixture[path] };
    },
    now: () => now,
    delay: async () => {},
  });
  assert.deepEqual(result, { ok: true, attempt: 2 });
});

for (const [description, path, override, reason] of [
  ['5xx', '/', { status: 503, body: 'private details' }, 'home http-status'],
  ['redirect', '/app', { status: 302 }, 'app http-status'],
  ['network', '/', new Error('private address and token'), 'home network-or-tls'],
  ['bad certificate', '/', { trusted: false }, 'home tls-invalid'],
  ['unknown certificate lifetime', '/', { expires: NaN }, 'home tls-invalid'],
  ['expiring certificate', '/', { expires: now + 13 * day }, 'home tls-expiring'],
  [
    'foreign bundle',
    '/',
    { body: '<script src="https://external.invalid/lib.js">' },
    'home unexpected-response',
  ],
  [
    'path traversal',
    '/',
    { body: '<script src="/assets/../private.js">' },
    'home unexpected-response',
  ],
  ['stale app shell', '/app', { body: '<script src="/assets/old.js">' }, 'app unexpected-response'],
  ['bundle missing', js, { status: 404 }, 'bundle http-status'],
  ['HTML served as JS', js, { body: ' <html>private</html>' }, 'bundle unexpected-response'],
  ['wrong JS type', js, { type: 'text/html' }, 'bundle unexpected-response'],
  ['wrong CSRF status', '/api/v1/auth/csrf', { status: 200 }, 'csrf http-status'],
  ['invalid JSON', '/api/v1/auth/csrf', { body: 'private' }, 'csrf unexpected-response'],
  ['wrong domain error', '/api/v1/auth/csrf', { body: '{}' }, 'csrf unexpected-response'],
  ['private health exposed', '/health', { status: 200 }, 'health-boundary http-status'],
  ['internal redirects', '/internal', { status: 301 }, 'internal-boundary http-status'],
]) {
  test(description + ' fails closed with a bounded public diagnostic', async () => {
    const { calls, result } = await run({ [path]: override });
    assert.deepEqual(result, { ok: false, attempt: 2, reason });
    assert.equal(calls.filter((p) => p === path).length, 2);
    assert.ok(calls.every((p) => Object.hasOwn(fixture, p)));
  });
}
