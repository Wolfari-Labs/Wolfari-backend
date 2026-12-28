import { createCipheriv, createDecipheriv, createHash, createPrivateKey, createPublicKey, randomBytes, randomInt, randomUUID, sign, timingSafeEqual, verify } from 'node:crypto';
import * as argon2 from 'argon2';

const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
const decode = (value: string) => JSON.parse(Buffer.from(value, 'base64url').toString('utf8')) as Record<string, unknown>;
export const digest = (value: string) => createHash('sha256').update(value).digest('hex');
export const newSecret = () => randomBytes(32).toString('base64url');

/** Six digits typed from the email; only its purpose/user-bound hash is stored. */
export const newEmailCode = () => String(randomInt(0, 1_000_000)).padStart(6, '0');
export const emailCodeHash = (purpose: string, userId: string, code: string) => digest(`${purpose}:${userId}:${code}`);
export function emailCodeMatches(stored: string, purpose: string, userId: string, code: string): boolean {
  const expected = Buffer.from(stored, 'utf8');
  const actual = Buffer.from(emailCodeHash(purpose, userId, code), 'utf8');
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}
// The delivery ciphertext carries "token|code"; base64url tokens never contain "|".
// Rows written before V002 hold only the token.
export const sealDelivery = (token: string, code: string) => `${token}|${code}`;
export function openDelivery(value: string): { token: string; code?: string } {
  const [token, code] = value.split('|');
  return code && /^[0-9]{6}$/.test(code) ? { token: token!, code } : { token: token! };
}

export function passwordPolicy(password: unknown): asserts password is string {
  if (typeof password !== 'string' || [...password].length < 8 || [...password].length > 128) {
    throw new Error('PASSWORD_POLICY');
  }
}

export const hashPassword = (password: string) => argon2.hash(password, { type: argon2.argon2id, memoryCost: 19456, timeCost: 2, parallelism: 1 });
export const verifyPassword = (hash: string, password: string) => argon2.verify(hash, password);
/** Checked when an email has no password, so that answer takes as long as a wrong password. */
const decoy = hashPassword(randomBytes(32).toString('base64url'));
export const verifyPasswordOrDecoy = async (hash: string | null | undefined, password: string) =>
  (await verifyPassword(hash ?? (await decoy), password)) && Boolean(hash);

export class IdentityCrypto {
  private readonly privateKey;
  private readonly publicKey;
  private readonly tokenKey;
  constructor(values: Record<string, string | undefined>) {
    if (!values.IDENTITY_ACCESS_PRIVATE_KEY || !values.IDENTITY_ACCESS_PUBLIC_KEY || !values.IDENTITY_TOKEN_KEY) throw new Error('IDENTITY_SECRET_MISSING');
    this.privateKey = createPrivateKey({ key: Buffer.from(values.IDENTITY_ACCESS_PRIVATE_KEY, 'base64'), format: 'der', type: 'pkcs8' });
    this.publicKey = createPublicKey({ key: Buffer.from(values.IDENTITY_ACCESS_PUBLIC_KEY, 'base64'), format: 'der', type: 'spki' });
    this.tokenKey = Buffer.from(values.IDENTITY_TOKEN_KEY, 'hex');
    if (this.tokenKey.length !== 32) throw new Error('IDENTITY_TOKEN_KEY_INVALID');
  }

  private signSessionToken(userId: string, familyId: string, purpose: { aud: 'wolfari.api'; role: string } | { aud: 'wolfari.reauth' }) {
    const now = Math.floor(Date.now() / 1000);
    const exp = now + (purpose.aud === 'wolfari.api' ? 900 : 300);
    const head = encode({ alg: 'RS256', typ: 'JWT' });
    const body = encode({ iss: 'wolfari.identity', ...purpose, sub: userId, sid: familyId, jti: randomUUID(), iat: now, exp });
    const data = `${head}.${body}`;
    const token = `${data}.${sign('RSA-SHA256', Buffer.from(data), this.privateKey).toString('base64url')}`;
    return { token, exp };
  }

  access(userId: string, familyId: string, role: string): string {
    return this.signSessionToken(userId, familyId, { aud: 'wolfari.api', role }).token;
  }

  verifyAccess(token: string): { userId: string; familyId: string; expiresAt: Date } | null {
    return this.verifySessionToken(token, 'wolfari.api');
  }

  reauth(userId: string, familyId: string) {
    const { token, exp } = this.signSessionToken(userId, familyId, { aud: 'wolfari.reauth' });
    return { reauthentication_token: token, expires_at: new Date(exp * 1000).toISOString() };
  }

  verifyReauth(token: string): { userId: string; familyId: string; expiresAt: Date } | null {
    return this.verifySessionToken(token, 'wolfari.reauth');
  }

  private verifySessionToken(token: string, audience: 'wolfari.api' | 'wolfari.reauth'): { userId: string; familyId: string; expiresAt: Date } | null {
    try {
      const parts = token.split('.');
      if (parts.length !== 3) return null;
      const head = decode(parts[0]!);
      const body = decode(parts[1]!);
      if (head.alg !== 'RS256' || head.typ !== 'JWT' || body.iss !== 'wolfari.identity' || body.aud !== audience) return null;
      if (typeof body.sub !== 'string' || typeof body.sid !== 'string' || typeof body.exp !== 'number' || body.exp <= Date.now() / 1000) return null;
      if (!verify('RSA-SHA256', Buffer.from(`${parts[0]}.${parts[1]}`), this.publicKey, Buffer.from(parts[2]!, 'base64url'))) return null;
      return { userId: body.sub, familyId: body.sid, expiresAt: new Date(body.exp * 1000) };
    } catch { return null; }
  }

  encrypt(value: string): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.tokenKey, iv);
    const data = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
    return `${iv.toString('base64url')}.${cipher.getAuthTag().toString('base64url')}.${data.toString('base64url')}`;
  }

  decrypt(value: string): string {
    const [iv, tag, data] = value.split('.');
    if (!iv || !tag || !data) throw new Error('INVALID_CIPHERTEXT');
    const cipher = createDecipheriv('aes-256-gcm', this.tokenKey, Buffer.from(iv, 'base64url'));
    cipher.setAuthTag(Buffer.from(tag, 'base64url'));
    return Buffer.concat([cipher.update(Buffer.from(data, 'base64url')), cipher.final()]).toString('utf8');
  }
}
