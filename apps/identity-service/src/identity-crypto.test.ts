import { generateKeyPairSync } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { hashPassword, IdentityCrypto, passwordPolicy, verifyPassword, verifyPasswordOrDecoy } from './identity-crypto.js';

describe('session token purposes', () => {
  it('binds reauthentication to the user and family for exactly five minutes, separate from access', () => {
    const pair = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const crypto = new IdentityCrypto({
      IDENTITY_ACCESS_PRIVATE_KEY: pair.privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64'),
      IDENTITY_ACCESS_PUBLIC_KEY: pair.publicKey.export({ type: 'spki', format: 'der' }).toString('base64'),
      IDENTITY_TOKEN_KEY: 'a'.repeat(64),
    });
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
      const access = crypto.access('user', 'family', 'USER');
      const { reauthentication_token: reauth, expires_at } = crypto.reauth('user', 'family');
      expect(expires_at).toBe('2026-01-01T00:05:00.000Z');
      expect(crypto.verifyAccess(reauth)).toBeNull();
      expect(crypto.verifyReauth(access)).toBeNull();
      expect(crypto.verifyReauth(reauth)).toEqual({
        userId: 'user', familyId: 'family', expiresAt: new Date('2026-01-01T00:05:00Z'),
      });
      vi.advanceTimersByTime(300_000);
      expect(crypto.verifyReauth(reauth)).toBeNull();
      expect(crypto.verifyAccess(access)).toMatchObject({ userId: 'user', familyId: 'family' });
    } finally { vi.useRealTimers(); }
  });
});

describe('password policy', () => {
  it.each([8, 128])('accepts %i Unicode code points', length => {
    for (const character of ['a', '😀']) expect(() => passwordPolicy(character.repeat(length))).not.toThrow();
  });
  it.each([0, 7, 129])('rejects %i Unicode code points', length => {
    for (const character of ['a', '😀']) expect(() => passwordPolicy(character.repeat(length))).toThrow('PASSWORD_POLICY');
  });
  it.each([undefined, null, 12345678, {}, []])('rejects non-string input: %j', value => {
    expect(() => passwordPolicy(value)).toThrow('PASSWORD_POLICY');
  });
  it('preserves exact passwords and existing long credentials with Argon2id', async () => {
    for (const password of ['Wolfari1', ' an existing longer password ']) {
      const hash = await hashPassword(password);
      expect(hash).toMatch(/^\$argon2id\$/);
      expect(await verifyPassword(hash, password)).toBe(true);
      expect(await verifyPassword(hash, password + 'x')).toBe(false);
      if (password.startsWith(' ')) expect(await verifyPassword(hash, password.trim())).toBe(false);
    }
  });
  it('spends the same work on an unknown email as on a wrong password, and never lets it in', async () => {
    const known = await hashPassword('Correct-horse1');
    expect(await verifyPasswordOrDecoy(known, 'Correct-horse1')).toBe(true);
    expect(await verifyPasswordOrDecoy(known, 'wrong')).toBe(false);
    for (const missing of [undefined, null]) expect(await verifyPasswordOrDecoy(missing, 'wrong')).toBe(false);
    const time = async (hash: string | undefined) => {
      const from = performance.now();
      for (let run = 0; run < 8; run++) await verifyPasswordOrDecoy(hash, 'wrong');
      return performance.now() - from;
    };
    const ratio = (await time(undefined)) / (await time(known));
    expect(ratio).toBeGreaterThan(0.4);
  });
});
