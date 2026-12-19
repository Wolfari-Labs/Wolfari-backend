import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createServer } from 'node:http';
import { createGoogleOAuth } from './google-oauth';

async function startFixture() {
  const { startGoogleOAuthFixture } = await import('../../../scripts/google-oauth-fixture.mjs');
  return startGoogleOAuthFixture({
    clientId: 'fixture-client.apps.googleusercontent.com', clientSecret: 'fixture-secret',
    redirectUri: 'http://127.0.0.1:5173/auth/google/callback',
  });
}

describe('Google OAuth with the actual SDK and loopback provider fixture', () => {
  let fixture: Awaited<ReturnType<typeof startFixture>>;
  beforeEach(async () => {
    fixture = await startFixture();
  });
  afterEach(async () => { await fixture?.close(); });
  const identity = { sub: 'sdk-fixture-user', email: 'sdk-fixture@example.test', emailVerified: true, name: 'SDK Fixture' };
  it('verifies the fixture-signed ID token with downloaded provider certificates', async () => {
    const input = fixture.issue(identity);
    const adapter = createGoogleOAuth({ NODE_ENV: 'test', ...fixture.env })!;
    await expect(adapter.exchange(input.code, input.code_verifier, input.redirect_uri)).resolves.toEqual(identity);
    expect(fixture.requests).toHaveLength(1);
  });
  it('keeps a single-use authorization code outage as 503 without retrying the code', async () => {
    const input = fixture.issue(identity, { status: 503 });
    const adapter = createGoogleOAuth({ NODE_ENV: 'test', ...fixture.env })!;
    await expect(adapter.exchange(input.code, input.code_verifier, input.redirect_uri)).rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE', status: 503 });
    expect(fixture.requests).toHaveLength(1);
  });
  it('classifies an invalid authorization code as 401 without retrying', async () => {
    const input = fixture.issue(identity, { status: 400 });
    const adapter = createGoogleOAuth({ NODE_ENV: 'test', ...fixture.env })!;
    await expect(adapter.exchange(input.code, input.code_verifier, input.redirect_uri)).rejects.toMatchObject({ code: 'UNAUTHENTICATED', status: 401 });
    expect(fixture.requests).toHaveLength(1);
  });
  it('bounds an unresponsive token endpoint to five seconds and returns 503', async () => {
    let requests = 0;
    const hanging = createServer((request) => { requests++; request.resume(); });
    await new Promise<void>((resolve) => hanging.listen(0, '127.0.0.1', resolve));
    const address = hanging.address();
    if (!address || typeof address === 'string') throw new Error('INVALID_TIMEOUT_FIXTURE_ADDRESS');
    try {
      const input = fixture.issue(identity);
      const adapter = createGoogleOAuth({ NODE_ENV: 'test', ...fixture.env, GOOGLE_OAUTH_TOKEN_URL: `http://127.0.0.1:${address.port}/token` })!;
      const started = Date.now();
      await expect(adapter.exchange(input.code, input.code_verifier, input.redirect_uri)).rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE', status: 503 });
      expect(Date.now() - started).toBeLessThan(7000);
      expect(requests).toBe(1);
    } finally {
      hanging.closeAllConnections();
      await new Promise<void>((resolve, reject) => hanging.close((error) => error ? reject(error) : resolve()));
    }
  }, 10000);
});
