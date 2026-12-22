// Read-only public checks. Never follow redirects or print response data.
import { get } from 'node:https';
import { setTimeout as sleep } from 'node:timers/promises';

const host = 'wolfari.thepiece.io.vn';
const minimumValidity = 14 * 24 * 60 * 60 * 1000;
class CheckFailure extends Error {}

async function readPublic(path) {
  const response = await new Promise((resolve, reject) => {
    get(
      {
        hostname: host,
        servername: host,
        path,
        agent: false,
        rejectUnauthorized: true,
        signal: AbortSignal.timeout(8000),
        headers: { 'Accept-Encoding': 'identity', 'User-Agent': 'Wolfari-public-monitor/1' },
      },
      resolve,
    ).once('error', reject);
  });
  try {
    const { socket, statusCode, headers } = response;
    const expires = Date.parse(socket.getPeerCertificate().valid_to);
    const limit = path.startsWith('/assets/') ? 6 * 1024 * 1024 : 256 * 1024;
    let size = 0;
    const chunks = [];
    for await (const chunk of response) {
      size += chunk.length;
      if (size > limit) throw new CheckFailure('body-too-large');
      chunks.push(chunk);
    }
    return {
      status: statusCode,
      type: headers['content-type']?.split(';')[0].trim().toLowerCase(),
      body: Buffer.concat(chunks).toString('utf8'),
      expires,
      trusted: socket.authorized,
    };
  } finally {
    response.destroy();
  }
}

function entry(page) {
  return page.body.match(/<script\b[^>]*\ssrc=["'](\/assets\/[A-Za-z0-9_.-]{1,180}\.js)["']/i)?.[1];
}

function signedOut(response) {
  try {
    return (
      response.type === 'application/json' &&
      JSON.parse(response.body)?.error?.code === 'UNAUTHENTICATED'
    );
  } catch {
    return false;
  }
}

async function once(read, now) {
  async function probe(label, path, status, check = () => true) {
    try {
      const result = await read(path);
      if (!result.trusted || !Number.isFinite(result.expires))
        throw new CheckFailure('tls-invalid');
      if (result.expires - now() < minimumValidity) throw new CheckFailure('tls-expiring');
      if (result.status !== status) throw new CheckFailure('http-status');
      if (!check(result)) throw new CheckFailure('unexpected-response');
      return result;
    } catch (error) {
      // Never include remote bodies, paths, headers or low-level error messages.
      const reason = error instanceof CheckFailure ? error.message : 'network-or-tls';
      throw new CheckFailure(label + ' ' + reason);
    }
  }

  const home = await probe('home', '/', 200, (r) => r.type === 'text/html' && entry(r));
  const asset = entry(home);
  await probe('app', '/app', 200, (r) => r.type === 'text/html' && entry(r) === asset);
  await probe(
    'bundle',
    asset,
    200,
    (r) =>
      ['text/javascript', 'application/javascript'].includes(r.type) &&
      /^[^<]/.test(r.body.trimStart()),
  );
  await probe('csrf', '/api/v1/auth/csrf', 401, signedOut);
  await probe('health-boundary', '/health', 404);
  await probe('internal-boundary', '/internal', 404);
}

export async function monitor({ read = readPublic, now = Date.now, delay = sleep } = {}) {
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      await once(read, now);
      return { ok: true, attempt };
    } catch (error) {
      if (attempt === 2)
        return {
          ok: false,
          attempt,
          reason: error instanceof CheckFailure ? error.message : 'unknown',
        };
      await delay(3000);
    }
  }
}

if (import.meta.main) {
  const result = await monitor();
  if (result.ok)
    console.log(
      'PASS public HTTPS, Web bundle, signed-out API and private routes. Attempt ' +
        result.attempt +
        '.',
    );
  else {
    console.error('::error::Public monitor failed twice. Check ' + result.reason + '.');
    process.exitCode = 1;
  }
}
