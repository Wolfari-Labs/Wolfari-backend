import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createGoogleOAuth, validateGoogleOAuthInput } from './google-oauth';

const google = vi.hoisted(() => ({
  construct: vi.fn(), getToken: vi.fn(), verifyIdToken: vi.fn(), interceptor: vi.fn(),
}));
vi.mock('google-auth-library', () => ({
  OAuth2Client: class {
    transporter = { interceptors: { request: { add: google.interceptor } } };
    constructor(options: unknown) { google.construct(options); }
    getToken = google.getToken;
    verifyIdToken = google.verifyIdToken;
  },
}));

const callback = 'http://127.0.0.1:5173/auth/google/callback';
const verifier = 'v'.repeat(43);
const config = {
  NODE_ENV: 'test', GOOGLE_OAUTH_CLIENT_ID: 'test-client.apps.googleusercontent.com',
  GOOGLE_OAUTH_CLIENT_SECRET: 'test-only-secret', GOOGLE_OAUTH_REDIRECT_URIS: callback,
};
const claims = () => ({
  iss: 'https://accounts.google.com', aud: config.GOOGLE_OAUTH_CLIENT_ID,
  exp: Math.floor(Date.now() / 1000) + 3600, sub: 'google-user-123',
  email: ' Alice@Example.com ', email_verified: true, name: 'Alice',
});

beforeEach(() => {
  vi.clearAllMocks();
  google.getToken.mockReset().mockResolvedValue({ tokens: { id_token: 'private-id-token' } });
  google.verifyIdToken.mockReset().mockResolvedValue({ getPayload: () => claims() });
});

describe('Google authorization code adapter', () => {
  it('is disabled with no provider configuration', () => {
    expect(createGoogleOAuth({})).toBeNull();
    expect(createGoogleOAuth({ GOOGLE_OAUTH_CLIENT_ID: '', GOOGLE_OAUTH_CLIENT_SECRET: '', GOOGLE_OAUTH_REDIRECT_URIS: '' })).toBeNull();
    expect(google.construct).not.toHaveBeenCalled();
  });
  it('exchanges PKCE code and verifies token for the configured client', async () => {
    const adapter = createGoogleOAuth(config)!;
    await expect(adapter.exchange('private-code', verifier, callback)).resolves.toEqual({
      sub: 'google-user-123', email: 'alice@example.com', emailVerified: true, name: 'Alice',
    });
    expect(google.getToken).toHaveBeenCalledWith({ code: 'private-code', codeVerifier: verifier, redirect_uri: callback });
    expect(google.verifyIdToken).toHaveBeenCalledWith({ idToken: 'private-id-token', audience: config.GOOGLE_OAUTH_CLIENT_ID });
    expect(google.construct).toHaveBeenCalledWith(expect.objectContaining({
      issuers: ['accounts.google.com', 'https://accounts.google.com'],
      useAuthRequestParameters: false,
      transporterOptions: { timeout: 5000, retry: false },
    }));
    const hook = google.interceptor.mock.calls[0]![0] as { resolved(value: unknown): unknown };
    await expect(hook.resolved({ timeout: 99999, retry: true, retryConfig: { retry: 3 }, url: 'fixture' })).resolves.toEqual({
      timeout: 5000, retry: false, retryConfig: { retry: 0, noResponseRetries: 0 }, url: 'fixture',
    });
  });
  it('keeps the unverified-email result explicit', async () => {
    google.verifyIdToken.mockResolvedValue({ getPayload: () => ({ ...claims(), email_verified: false }) });
    await expect(createGoogleOAuth(config)!.exchange('code', verifier, callback)).resolves.toMatchObject({ emailVerified: false });
  });
  it.each([
    { code: '' }, { code: 'x'.repeat(2049) }, { code: 42 },
    { code_verifier: 'short' }, { code_verifier: 'x'.repeat(129) }, { code_verifier: '!'.repeat(43) },
    { redirect_uri: callback + '/' }, { redirect_uri: 'https://evil.example/callback' },
  ])('rejects invalid input before any provider calls: %j', async (override) => {
    const input = { code: 'code', code_verifier: verifier, redirect_uri: callback, ...override };
    expect(() => validateGoogleOAuthInput(input, [callback])).toThrowError(expect.objectContaining({ code: 'VALIDATION_FAILED', status: 400 }));
    await expect(createGoogleOAuth(config)!.exchange(input.code as string, input.code_verifier, input.redirect_uri)).rejects.toMatchObject({ code: 'VALIDATION_FAILED', status: 400 });
    expect(google.getToken).not.toHaveBeenCalled();
  });
  it.each([
    { response: { status: 400, data: { error: 'invalid_grant', code: 'private-code' } } },
    { response: { status: 401 } },
  ])('maps invalid authorization codes to a sanitized 401', async (upstream) => {
    google.getToken.mockRejectedValue(upstream);
    await expect(createGoogleOAuth(config)!.exchange('code', verifier, callback)).rejects.toMatchObject({ code: 'UNAUTHENTICATED', status: 401 });
  });
  it.each([
    { response: { status: 503 } }, { response: { status: 429 } },
    { code: 'ECONNREFUSED' }, { name: 'TimeoutError' }, { name: 'GaxiosError' },
    { name: 'Error', code: 'TimeoutError' }, { name: 'Error', code: 'AbortError' },
  ])('maps provider/network failures to 503', async (upstream) => {
    google.getToken.mockRejectedValue(upstream);
    await expect(createGoogleOAuth(config)!.exchange('code', verifier, callback)).rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE', status: 503 });
  });
  it('maps certificate retrieval failure to 503', async () => {
    google.verifyIdToken.mockRejectedValue({ response: { status: 404 } });
    await expect(createGoogleOAuth(config)!.exchange('code', verifier, callback)).rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE', status: 503 });
  });
  it('does not retain upstream secret-bearing errors', async () => {
    google.getToken.mockRejectedValue({ response: { status: 503, data: 'private-code private-token private-secret' }, message: 'private-code' });
    const error = await createGoogleOAuth(config)!.exchange('code', verifier, callback).catch((value: unknown) => value);
    expect(JSON.stringify(error)).not.toMatch(/private-code|private-token|private-secret/);
    expect(error).not.toHaveProperty('cause');
  });
  it('rejects token signature/audience verification errors', async () => {
    google.verifyIdToken.mockRejectedValue(new Error('invalid signature containing private-id-token'));
    await expect(createGoogleOAuth(config)!.exchange('code', verifier, callback)).rejects.toMatchObject({ code: 'UNAUTHENTICATED', status: 401 });
  });
  it.each([
    { iss: 'https://evil.example' }, { aud: 'another-client' },
    { exp: Math.floor(Date.now() / 1000) - 1 }, { exp: NaN },
    { sub: '' }, { sub: undefined }, { email: undefined }, { email: 'invalid-email' },
  ])('checks returned claims beyond library clock skew: %j', async (override) => {
    google.verifyIdToken.mockResolvedValue({ getPayload: () => ({ ...claims(), ...override }) });
    await expect(createGoogleOAuth(config)!.exchange('code', verifier, callback)).rejects.toMatchObject({ code: 'UNAUTHENTICATED', status: 401 });
  });
  it('rejects a token endpoint response without an ID token', async () => {
    google.getToken.mockResolvedValue({ tokens: { access_token: 'provider-access' } });
    await expect(createGoogleOAuth(config)!.exchange('code', verifier, callback)).rejects.toMatchObject({ code: 'UNAUTHENTICATED', status: 401 });
    expect(google.verifyIdToken).not.toHaveBeenCalled();
  });
  it('only overrides the endpoints provided for an isolated fixture', () => {
    createGoogleOAuth({ ...config, GOOGLE_OAUTH_TOKEN_URL: 'http://127.0.0.1:4100/token', GOOGLE_OAUTH_CERTS_URL: 'http://127.0.0.1:4100/certs' });
    expect(google.construct).toHaveBeenCalledWith(expect.objectContaining({ endpoints: {
      oauth2TokenUrl: 'http://127.0.0.1:4100/token', oauth2FederatedSignonPemCertsUrl: 'http://127.0.0.1:4100/certs',
    } }));
  });
});
