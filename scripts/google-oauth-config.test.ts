import { describe, expect, it, vi } from 'vitest';
import { apps, appEnvironment, localGoogleOAuth, readEnv } from './config.mjs';

describe('Google OAuth launcher configuration isolation', () => {
  const configured = {
    GOOGLE_OAUTH_CLIENT_ID: 'fixture-client', GOOGLE_OAUTH_CLIENT_SECRET: 'fixture-secret',
    GOOGLE_OAUTH_REDIRECT_URIS: 'http://127.0.0.1:5173/auth/google/callback',
    GOOGLE_OAUTH_TOKEN_URL: 'http://127.0.0.1:4100/token', GOOGLE_OAUTH_CERTS_URL: 'http://127.0.0.1:4100/certs',
  };
  it('provides all configured provider keys and WEB_ORIGIN only to Identity', () => {
    for (const app of apps) {
      const selected = appEnvironment(app, { ...configured, WEB_ORIGIN: 'https://wolfari.example.com' }, {});
      for (const [key, value] of Object.entries(configured)) {
        if (app.name === 'identity-service') expect(selected[key]).toBe(value);
        else expect(selected).not.toHaveProperty(key);
      }
      if (app.name === 'identity-service') expect(selected.WEB_ORIGIN).toBe('https://wolfari.example.com');
    }
  });
  it('strips inherited provider configuration and credentials from every app', () => {
    for (const app of apps) {
      const selected = appEnvironment(app, {}, configured);
      for (const key of Object.keys(configured)) expect(selected).not.toHaveProperty(key);
    }
  });
  it('does not inherit unknown GOOGLE_OAUTH variables', () => {
    for (const app of apps) {
      expect(appEnvironment(app, {}, { GOOGLE_OAUTH_UNKNOWN_SECRET: 'private' })).not.toHaveProperty('GOOGLE_OAUTH_UNKNOWN_SECRET');
    }
  });
  it('uses the local root client only as a complete fallback and never imports test endpoints', async () => {
    const loadRoot = vi.fn(async () => ({ ...configured, POSTGRES_PASSWORD: 'private' }));
    const selected = await localGoogleOAuth({ GOOGLE_OAUTH_CLIENT_ID: '' }, loadRoot);
    expect(selected).toEqual({
      GOOGLE_OAUTH_CLIENT_ID: configured.GOOGLE_OAUTH_CLIENT_ID,
      GOOGLE_OAUTH_CLIENT_SECRET: configured.GOOGLE_OAUTH_CLIENT_SECRET,
      GOOGLE_OAUTH_REDIRECT_URIS: configured.GOOGLE_OAUTH_REDIRECT_URIS,
    });
    const partial = { GOOGLE_OAUTH_CLIENT_ID: 'different-client' };
    expect(await localGoogleOAuth(partial, loadRoot)).toEqual(partial);
    expect(loadRoot).toHaveBeenCalledOnce();
  });
  it('keeps Google optional without a root env file but still requires normal service files', async () => {
    const missing = 'missing-google-oauth-fixture/.env';
    await expect(localGoogleOAuth({}, () => readEnv(missing, { optional: true }))).resolves.toEqual({});
    await expect(readEnv(missing)).rejects.toThrow('Thiếu cấu hình');
  });
});
