import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { createServer } from 'node:http';

/** A loopback-only Google token/certificate fixture; never contacts Google. */
export async function startGoogleOAuthFixture({ clientId, clientSecret, redirectUri, browserKey }) {
  const pair = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const publicKey = pair.publicKey.export({ type: 'spki', format: 'pem' });
  const kid = 'wolfari-google-integration';
  const codes = new Map();
  const sensitive = [clientSecret];
  const requests = [];
  const challenge = value => createHash('sha256').update(value).digest('base64url');
  function issueCode(identity, codeChallenge, claims = {}, status = 200) {
    const code = randomBytes(32).toString('base64url');
    codes.set(code, { identity, codeChallenge, claims, status });
    sensitive.push(code);
    return code;
  }
  const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
  const reply = (response, status, value, cache = 'no-store') => {
    response.writeHead(status, { 'content-type': 'application/json', 'cache-control': cache });
    response.end(JSON.stringify(value));
  };
  const server = createServer(async (request, response) => {
    try {
      if (request.method === 'GET' && request.url === '/certs') {
        reply(response, 200, { [kid]: publicKey }, 'public, max-age=60');
        return;
      }
      // Only paired-smoke enables this route. Its Playwright driver forwards the
      // challenge from the intercepted authorize URL, never the browser's verifier.
      const authorize = browserKey && request.url === '/authorize' &&
        request.headers.authorization === `Bearer ${browserKey}`;
      if (request.method !== 'POST' || (!authorize && request.url !== '/token')) {
        reply(response, 404, { error: 'not_found' });
        return;
      }
      let body = '';
      for await (const chunk of request) {
        body += String(chunk);
        if (body.length > 8192) {
          reply(response, 413, { error: 'invalid_request' });
          return;
        }
      }
      const form = new URLSearchParams(body);
      if (authorize) {
        const email = form.get('email');
        const pkce = form.get('code_challenge');
        if (!/^[a-f0-9]{32}@example\.test$/.test(email ?? '') || !/^[\w-]{43}$/.test(pkce ?? '')) {
          reply(response, 400, { error: 'invalid_request' });
          return;
        }
        reply(response, 200, { code: issueCode({ sub: `paired-${email}`, email }, pkce) });
        return;
      }
      const code = form.get('code');
      const issued = codes.get(code);
      requests.push({ accepted: Boolean(issued), code });
      if (!issued || form.get('grant_type') !== 'authorization_code' ||
          form.get('client_id') !== clientId || form.get('client_secret') !== clientSecret ||
          form.get('redirect_uri') !== redirectUri || challenge(form.get('code_verifier') ?? '') !== issued.codeChallenge) {
        reply(response, 400, { error: 'invalid_grant' });
        return;
      }
      codes.delete(code);
      if (issued.status !== 200) {
        reply(response, issued.status, { error: issued.status >= 500 ? 'server_error' : 'invalid_grant' });
        return;
      }
      const now = Math.floor(Date.now() / 1000);
      const payload = {
        iss: 'https://accounts.google.com', aud: clientId, iat: now, exp: now + 3600,
        sub: issued.identity.sub, email: issued.identity.email,
        email_verified: issued.identity.emailVerified ?? true,
        name: issued.identity.name ?? 'Google Integration', ...issued.claims,
      };
      const data = `${encode({ alg: 'RS256', typ: 'JWT', kid })}.${encode(payload)}`;
      const token = `${data}.${sign('RSA-SHA256', Buffer.from(data), pair.privateKey).toString('base64url')}`;
      sensitive.push(token);
      reply(response, 200, { id_token: token, access_token: randomBytes(32).toString('base64url'), token_type: 'Bearer', expires_in: 3600 });
    } catch {
      if (!response.headersSent) reply(response, 500, { error: 'fixture_error' });
      else response.destroy();
    }
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('INVALID_GOOGLE_FIXTURE_ADDRESS');
  const origin = `http://127.0.0.1:${address.port}`;
  return {
    env: {
      GOOGLE_OAUTH_CLIENT_ID: clientId,
      GOOGLE_OAUTH_CLIENT_SECRET: clientSecret,
      GOOGLE_OAUTH_REDIRECT_URIS: redirectUri,
      GOOGLE_OAUTH_TOKEN_URL: `${origin}/token`,
      GOOGLE_OAUTH_CERTS_URL: `${origin}/certs`,
    },
    requests,
    sensitive,
    issue(identity, { claims = {}, status = 200 } = {}) {
      const codeVerifier = randomBytes(32).toString('base64url');
      const code = issueCode(identity, challenge(codeVerifier), claims, status);
      sensitive.push(codeVerifier);
      return { code, code_verifier: codeVerifier, redirect_uri: redirectUri };
    },
    async close() {
      server.closeIdleConnections();
      await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    },
  };
}
