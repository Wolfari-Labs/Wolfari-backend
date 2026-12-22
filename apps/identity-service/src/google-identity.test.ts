import 'reflect-metadata';
import { generateKeyPairSync } from 'node:crypto';
import { ConfigService } from '@nestjs/config';
import type { DatabaseProvider } from '@wolfari/database';
import { describe, expect, it, vi } from 'vitest';
import { emailCodeHash, hashPassword, verifyPassword } from './identity-crypto';
import { IdentityError, IdentityService } from './identity.service';
import { IdentityController } from './identity.controller';
import type { GoogleIdentity } from './google-oauth';

const pair = generateKeyPairSync('rsa', { modulusLength: 2048 });
const redirect = 'https://app.example.com/auth/google/callback';
const input = { code: 'one-use-code', code_verifier: 'a'.repeat(43), redirect_uri: redirect };
const googleMethod = { google_code: input.code, code_verifier: input.code_verifier, redirect_uri: redirect };
const identity: GoogleIdentity = { sub: 'google-sub', email: 'alice@example.com', emailVerified: true, name: 'Alice' };
const user = {
  id: 'user', email: identity.email, full_name: 'Alice', status: 'ACTIVE', system_role: 'USER',
  email_verified_at: new Date(), avatar_object_key: null, version: 1,
};
const result = (...rows: unknown[]) => ({ rows });

function setup(mode: 'closed' | 'allowlist' | 'public' = 'public', disabled = false) {
  const query = vi.fn();
  const txQuery = vi.fn();
  const withTransaction = vi.fn(async (work) => work({ query: txQuery }));
  const exchange = vi.fn(async (): Promise<GoogleIdentity> => identity);
  const config = new ConfigService({
    NODE_ENV: 'production', WOLFARI_DEPLOYMENT_PROFILE: 'single-host-production',
    IDENTITY_REGISTRATION_MODE: mode, IDENTITY_REGISTRATION_ALLOWLIST: 'allowed@example.com',
    IDENTITY_LINK_BASE_URL: 'https://app.example.com', GOOGLE_OAUTH_REDIRECT_URIS: redirect,
    IDENTITY_ACCESS_PRIVATE_KEY: pair.privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64'),
    IDENTITY_ACCESS_PUBLIC_KEY: pair.publicKey.export({ type: 'spki', format: 'der' }).toString('base64'),
    IDENTITY_TOKEN_KEY: 'a'.repeat(64),
  });
  const service = new IdentityService({ query, withTransaction } as unknown as DatabaseProvider, config, disabled ? null : { exchange });
  return { service, query, txQuery, withTransaction, exchange };
}

describe('Google login', () => {
  it('creates a verified profile without a password, falling back to the email local part', async () => {
    const { service, exchange, txQuery, withTransaction } = setup();
    exchange.mockImplementationOnce(async () => {
      expect(withTransaction).not.toHaveBeenCalled();
      return { ...identity, name: ' '.repeat(160) };
    });
    txQuery.mockResolvedValueOnce(result()).mockResolvedValueOnce(result({ ...user, full_name: 'alice' })).mockResolvedValue(result());
    const login = await service.googleLogin(input);
    expect(login.profile).toMatchObject({ id: user.id, full_name: 'alice', email_verified_at: user.email_verified_at.toISOString() });
    expect(service.crypto.verifyAccess(login.access_token)?.userId).toBe(user.id);
    expect(txQuery).toHaveBeenCalledWith(expect.stringContaining('email_verified_at'), [identity.email, 'alice']);
    expect(txQuery).toHaveBeenCalledWith(expect.stringContaining('INSERT INTO oauth_accounts'), [user.id, identity.sub, identity.email]);
    expect(txQuery.mock.calls.some(([sql]) => sql.includes('INTO credentials'))).toBe(false);
    expect(login.profile.has_password).toBe(false);
  });

  it('uses the linked subject even if the provider email changed and registration is closed', async () => {
    const { service, txQuery, exchange } = setup('closed');
    exchange.mockResolvedValueOnce({ ...identity, email: 'changed@example.com' });
    txQuery.mockResolvedValueOnce(result({ ...user, linked: true })).mockResolvedValue(result());
    expect((await service.googleLogin(input)).profile).toMatchObject({ id: user.id, email: user.email });
    expect(txQuery).toHaveBeenCalledWith(expect.stringContaining('UPDATE oauth_accounts'), [identity.sub, 'changed@example.com']);
  });

  it('requires explicit linking for an email collision and writes nothing', async () => {
    const { service, txQuery } = setup();
    txQuery.mockResolvedValueOnce(result({ ...user, linked: false }));
    await expect(service.googleLogin(input)).rejects.toMatchObject({ status: 409, code: 'STATE_CONFLICT', details: { reason: 'GOOGLE_LINK_REQUIRED' } });
    expect(txQuery).toHaveBeenCalledOnce();
  });

  it.each(['closed', 'allowlist'] as const)('applies %s registration to new users', async mode => {
    const { service, txQuery } = setup(mode);
    txQuery.mockResolvedValueOnce(result());
    await expect(service.googleLogin(input)).rejects.toMatchObject({ status: 403 });
    expect(txQuery).toHaveBeenCalledOnce();
  });

  it('rejects a locked linked user without issuing a session', async () => {
    const { service, txQuery } = setup();
    txQuery.mockResolvedValueOnce(result({ ...user, linked: true, status: 'LOCKED' }));
    await expect(service.googleLogin(input)).rejects.toMatchObject({ status: 401 });
    expect(txQuery).toHaveBeenCalledOnce();
  });

  it('rejects invalid input, unverified email or provider failure before opening a transaction', async () => {
    const { service, exchange, query, withTransaction } = setup();
    await expect(service.googleLogin({ ...input, redirect_uri: redirect + '/' })).rejects.toMatchObject({ status: 400 });
    expect(exchange).not.toHaveBeenCalled();
    exchange.mockResolvedValueOnce({ ...identity, emailVerified: false });
    await expect(service.googleLogin(input)).rejects.toMatchObject({ status: 401 });
    exchange.mockRejectedValueOnce(new IdentityError('SERVICE_UNAVAILABLE', 503));
    await expect(service.googleLogin(input)).rejects.toMatchObject({ status: 503 });
    expect(query).not.toHaveBeenCalled();
    expect(withTransaction).not.toHaveBeenCalled();
  });

  it('retries a unique collision once without consuming the Google code again', async () => {
    const { service, txQuery, exchange, withTransaction } = setup();
    txQuery.mockResolvedValueOnce(result()).mockRejectedValueOnce({ code: '23505' })
      .mockResolvedValueOnce(result({ ...user, linked: true })).mockResolvedValue(result());
    expect((await service.googleLogin(input)).profile.id).toBe(user.id);
    expect(exchange).toHaveBeenCalledOnce();
    expect(withTransaction).toHaveBeenCalledTimes(2);
  });

  it('sets a first password with an email code and revokes existing Google sessions', async () => {
    const { service, txQuery } = setup();
    const token = {
      id: 'reset-id', user_id: user.id, failed_attempts: 0, expires_at: new Date(Date.now() + 60_000),
      code_hash: emailCodeHash('RESET_PASSWORD', user.id, '012345'),
    };
    txQuery.mockResolvedValueOnce(result(user)).mockResolvedValueOnce(result(token)).mockResolvedValue(result());
    await service.resetPassword({ email: user.email, code: '012345', new_password: 'First-password1' });
    const upsert = txQuery.mock.calls.find(([sql]) => sql.includes('INSERT INTO credentials'));
    expect(upsert?.[0]).toContain('ON CONFLICT (user_id) DO UPDATE');
    expect(upsert?.[1][0]).toBe(user.id);
    expect(await verifyPassword(upsert![1][1], 'First-password1')).toBe(true);
    expect(txQuery).toHaveBeenCalledWith(expect.stringContaining('UPDATE refresh_sessions SET revoked_at'), [user.id]);
  });
});

describe('first password of a Google account', () => {
  const password = 'First-password1';
  const reauth = (service: IdentityService, family = 'family') => service.crypto.reauth(user.id, family).reauthentication_token;

  it('stores the password after Google reauthentication and revokes every session', async () => {
    const { service, txQuery } = setup();
    txQuery.mockResolvedValueOnce(result(user)).mockResolvedValueOnce(result({ ok: true }))
      .mockResolvedValueOnce(result({ user_id: user.id })).mockResolvedValue(result());
    await service.setFirstPassword(user.id, 'family', reauth(service), password);
    const [sql, values] = txQuery.mock.calls[2]!;
    expect(sql).toContain('ON CONFLICT (user_id) DO NOTHING');
    expect(await verifyPassword(values[1], password)).toBe(true);
    expect(txQuery).toHaveBeenCalledWith(expect.stringContaining('UPDATE refresh_sessions SET revoked_at'), [user.id]);
    expect(txQuery).toHaveBeenCalledWith(expect.stringContaining("purpose='RESET_PASSWORD'"), [user.id]);
  });

  it('never accepts a plain session, another session or an expired proof', async () => {
    const { service, withTransaction } = setup();
    const now = vi.spyOn(Date, 'now').mockReturnValue(Date.now() - 301_000);
    const expired = reauth(service);
    now.mockRestore();
    for (const token of [undefined, service.crypto.access(user.id, 'family', 'USER'), reauth(service, 'other'), expired])
      await expect(service.setFirstPassword(user.id, 'family', token, password)).rejects.toMatchObject({ status: 401 });
    expect(withTransaction).not.toHaveBeenCalled();
  });

  it('cannot replace an existing password', async () => {
    const { service, txQuery } = setup();
    txQuery.mockResolvedValueOnce(result(user)).mockResolvedValueOnce(result({ ok: true })).mockResolvedValueOnce(result());
    await expect(service.setFirstPassword(user.id, 'family', reauth(service), password))
      .rejects.toMatchObject({ status: 409, code: 'STATE_CONFLICT', details: { reason: 'PASSWORD_ALREADY_SET' } });
    expect(txQuery).toHaveBeenCalledTimes(3);
  });

  it('says why a password cannot be changed only when there is none', async () => {
    const { service, query } = setup();
    query.mockResolvedValueOnce(result());
    await expect(service.changePassword(user.id, 'anything', password))
      .rejects.toMatchObject({ status: 401, code: 'UNAUTHENTICATED', details: { reason: 'PASSWORD_NOT_SET' } });
    query.mockResolvedValueOnce(result({ password_hash: await hashPassword('Current-password1') }));
    await expect(service.changePassword(user.id, 'wrong', password))
      .rejects.toMatchObject({ status: 401, code: 'UNAUTHENTICATED', details: null });
    // Signed out, an account without a password looks like any other failed login.
    query.mockResolvedValueOnce(result());
    await expect(service.login({ email: user.email, password })).rejects.toMatchObject({ status: 401, details: null });
  });

  it('reports has_password on the own profile', async () => {
    const { service, query } = setup();
    query.mockResolvedValueOnce(result({ ...user, google_linked: true, has_password: false })).mockResolvedValueOnce(result({ ...user, has_password: true }));
    expect(await service.profile(user.id)).toMatchObject({ google_linked: true, has_password: false });
    expect(await service.profile(user.id)).toMatchObject({ google_linked: false, has_password: true });
    expect(query.mock.calls[0]![0]).toContain('AS has_password');
  });
});

describe('reauthentication and linking', () => {
  it('disables only Google operations and still checks password credentials', async () => {
    const { service, txQuery, query } = setup('public', true);
    for (const action of [service.googleLogin(input), service.linkGoogle(user.id, 'family', input), service.reauthenticate(user.id, 'family', googleMethod)]) {
      await expect(action).rejects.toMatchObject({ status: 404, code: 'RESOURCE_NOT_FOUND' });
    }
    const credentials = { password_hash: await hashPassword('password1') };
    query.mockResolvedValue(result(credentials));
    txQuery.mockResolvedValueOnce(result(user)).mockResolvedValueOnce(result({ ok: true })).mockResolvedValueOnce(result(credentials));
    await expect(service.reauthenticate(user.id, 'family', { password: 'bad' })).rejects.toMatchObject({ status: 401 });
    const proof = await service.reauthenticate(user.id, 'family', { password: 'password1' });
    expect(service.crypto.verifyReauth(proof.reauthentication_token)).toEqual({
      userId: user.id, familyId: 'family', expiresAt: new Date(proof.expires_at),
    });
  });

  it('requires one complete authentication method and the linked Google subject', async () => {
    const { service, exchange, txQuery } = setup();
    for (const body of [{}, { google_code: 'only' }, { ...googleMethod, password: 'both' }]) {
      await expect(service.reauthenticate(user.id, 'family', body)).rejects.toMatchObject({ status: 400 });
    }
    expect(exchange).not.toHaveBeenCalled();
    txQuery.mockResolvedValueOnce(result(user)).mockResolvedValueOnce(result({ ok: true })).mockResolvedValueOnce(result({ provider_user_id: 'different' }));
    await expect(service.reauthenticate(user.id, 'family', googleMethod)).rejects.toMatchObject({ status: 401 });
  });

  it('rejects an access token, another user or family, an expired proof and a revoked session before exchange', async () => {
    const { service, exchange, query } = setup();
    const { crypto } = service;
    const now = vi.spyOn(Date, 'now').mockReturnValue(Date.now() - 301_000);
    const proof = (id: string, family: string) => crypto.reauth(id, family).reauthentication_token;
    const expired = proof(user.id, 'family');
    now.mockRestore();
    query.mockResolvedValue(result({ ok: false }));
    for (const token of [crypto.access(user.id, 'family', 'USER'), proof('other', 'family'), proof(user.id, 'other'), expired, proof(user.id, 'family')]) {
      await expect(service.linkGoogle(user.id, 'family', { ...input, reauthentication_token: token })).rejects.toMatchObject({ status: 401 });
    }
    expect(exchange).not.toHaveBeenCalled();
    expect(query).toHaveBeenCalledOnce();
  });

  it('rechecks revocation under the user lock after provider exchange', async () => {
    const { service, query, txQuery, exchange } = setup();
    query.mockResolvedValue(result({ ok: true }));
    txQuery.mockResolvedValueOnce(result(user)).mockResolvedValueOnce(result({ ok: false }));
    const { reauthentication_token } = service.crypto.reauth(user.id, 'family');
    await expect(service.linkGoogle(user.id, 'family', { ...input, reauthentication_token })).rejects.toMatchObject({ status: 401 });
    expect(exchange).toHaveBeenCalledOnce();
    expect(txQuery).toHaveBeenCalledTimes(2);
  });

  it('rejects existing links and unique collisions instead of replacing an account', async () => {
    const { service, query, txQuery } = setup();
    query.mockResolvedValue(result({ ok: true }));
    const proof = { ...input, reauthentication_token: service.crypto.reauth(user.id, 'family').reauthentication_token };
    for (const conflict of [result({ id: 'existing' }), result()]) {
      txQuery.mockResolvedValueOnce(result(user)).mockResolvedValueOnce(result({ ok: true })).mockResolvedValueOnce(conflict);
      if (!conflict.rows.length) txQuery.mockRejectedValueOnce({ code: '23505' });
      await expect(service.linkGoogle(user.id, 'family', proof)).rejects.toMatchObject({ status: 409, code: 'STATE_CONFLICT' });
    }
  });

  it('returns the same profile for explicit linking and later login', async () => {
    const { service, query, txQuery } = setup();
    query.mockResolvedValue(result({ ok: true }));
    txQuery.mockResolvedValueOnce(result(user)).mockResolvedValueOnce(result({ ok: true }))
      .mockResolvedValueOnce(result()).mockResolvedValueOnce(result())
      .mockResolvedValueOnce(result({ ...user, linked: true })).mockResolvedValue(result());
    const { reauthentication_token } = service.crypto.reauth(user.id, 'family');
    const linked = await service.linkGoogle(user.id, 'family', { ...input, reauthentication_token });
    expect(linked.id).toBe(user.id);
    expect((await service.googleLogin({ ...input, code: 'fresh-code' })).profile).toEqual(linked);
  });

  it('rejects extra fields and requires a bearer for protected routes', async () => {
    const { service, exchange } = setup();
    const controller = new IdentityController(service, {} as never);
    await expect(controller.google({ ...input, user_id: 'other' })).rejects.toMatchObject({ status: 400 });
    await expect(controller.linkGoogle(undefined, input)).rejects.toMatchObject({ status: 401 });
    await expect(controller.reauthenticate(undefined, googleMethod)).rejects.toMatchObject({ status: 401 });
    expect(exchange).not.toHaveBeenCalled();
  });
});
