import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'node:crypto';
import { DatabaseProvider } from '@wolfari/database';
import { currentCorrelationId, PRODUCTION_PROFILE, trialEmails } from '@wolfari/common';
import { parseEventForPublish } from '@wolfari/contracts/events';
import type { PoolClient } from 'pg';
import { verifyPasswordOrDecoy, IdentityCrypto, digest, emailCodeHash, emailCodeMatches, hashPassword, newEmailCode, newSecret, openDelivery, passwordPolicy, sealDelivery, verifyPassword } from './identity-crypto';
import { IdentityError } from './identity-error';
import { GOOGLE_OAUTH, validateGoogleOAuthInput } from './google-oauth';
import type { GoogleOAuth } from './google-oauth';

export { IdentityError } from './identity-error';

type User = { id: string; email: string; full_name: string; avatar_object_key: string | null; system_role: string; status: string; email_verified_at: Date | null; version: number; password_hash?: string; google_linked?: boolean; has_password?: boolean };
type Session = { id: string; user_id: string; family_id: string; token_hash: string; expires_at: Date; revoked_at: Date | null; replaced_by_session_id: string | null };
type OneTime = { id: string; user_id: string; purpose: string; expires_at: Date; used_at: Date | null; revoked_at: Date | null; delivery_token_ciphertext: string | null; code_hash: string | null; failed_attempts: number };
type Purpose = 'VERIFY_EMAIL' | 'RESET_PASSWORD';
/** A token stops accepting codes after this many wrong guesses (V002 CHECK caps the column). */
export const MAX_CODE_ATTEMPTS = 5;

// Expose only which login methods exist, on the account owner's own profile.
const loginMethodsSql = "EXISTS(SELECT 1 FROM oauth_accounts WHERE user_id=users.id AND provider='google') AS google_linked, EXISTS(SELECT 1 FROM credentials WHERE user_id=users.id) AS has_password";
const lockProfileSql = `SELECT users.*, ${loginMethodsSql} FROM users WHERE id=$1 FOR UPDATE`;

// A transaction can wait on the user lock past a session's expiry. Check the
// actual database clock, not the timestamp captured when the transaction began.
const activeFamilySql = `SELECT EXISTS(
  SELECT 1 FROM refresh_sessions WHERE user_id=$1 AND family_id=$2
    AND revoked_at IS NULL AND replaced_by_session_id IS NULL AND expires_at>clock_timestamp()
) AS ok`;

const fail = (code: string, status: number, message?: string, details?: Record<string, unknown>): never => { throw new IdentityError(code, status, message, details); };
const passwordNotSet = { reason: 'PASSWORD_NOT_SET' };
const normalizeEmail = (input: unknown): string => {
  if (typeof input !== 'string') return fail('VALIDATION_FAILED', 400);
  const email = input.trim().toLowerCase();
  if (email.length > 255 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return fail('VALIDATION_FAILED', 400);
  return email;
};
const validName = (input: unknown): string => {
  if (typeof input !== 'string') return fail('VALIDATION_FAILED', 400);
  const name = input.trim();
  if (!name || name.length > 150) return fail('VALIDATION_FAILED', 400);
  return name;
};
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

@Injectable()
export class IdentityService {
  readonly crypto: IdentityCrypto;
  private readonly linkBase: string;
  private readonly linkPaths: Record<string, string>;
  private readonly registrationAllowlist?: Set<string>;
  private readonly publicDeployment: boolean;
  private readonly googleRedirectUris: readonly string[];
  constructor(private readonly db: DatabaseProvider, config: ConfigService, @Inject(GOOGLE_OAUTH) private readonly google: GoogleOAuth | null = null) {
    const production = config.get('NODE_ENV') === 'production' || process.env.NODE_ENV === 'production';
    this.publicDeployment = production && config.get('WOLFARI_DEPLOYMENT_PROFILE') === PRODUCTION_PROFILE;
    if (production) {
      const mode = this.publicDeployment ? config.get('IDENTITY_REGISTRATION_MODE') : 'allowlist';
      if (mode === 'allowlist') this.registrationAllowlist = trialEmails(config.get('IDENTITY_REGISTRATION_ALLOWLIST'));
      else if (mode === 'closed') this.registrationAllowlist = new Set();
      else if (mode !== 'public') throw new Error('Invalid registration mode');
    }
    this.crypto = new IdentityCrypto({
      IDENTITY_ACCESS_PRIVATE_KEY: config.get('IDENTITY_ACCESS_PRIVATE_KEY'),
      IDENTITY_ACCESS_PUBLIC_KEY: config.get('IDENTITY_ACCESS_PUBLIC_KEY'),
      IDENTITY_TOKEN_KEY: config.get('IDENTITY_TOKEN_KEY'),
    });
    this.linkBase = config.getOrThrow<string>('IDENTITY_LINK_BASE_URL').replace(/\/$/, '');
    this.googleRedirectUris = (config.get<string>('GOOGLE_OAUTH_REDIRECT_URIS') ?? '').split(',').map(value => value.trim()).filter(Boolean);
    this.linkPaths = {
      verify: config.get<string>('IDENTITY_VERIFY_LINK_PATH') ?? '/api/v1/auth/local/verify',
      reset: config.get<string>('IDENTITY_RESET_LINK_PATH') ?? '/api/v1/auth/local/reset',
    };
    if (Object.values(this.linkPaths).some(path => !/^\/[a-zA-Z0-9/_-]+$/.test(path) || path.startsWith('//')))
      throw new Error('Identity link path must be a local absolute path');
  }

  private projection(user: User) {
    return { id: user.id, email: user.email, full_name: user.full_name, avatar: user.avatar_object_key ? '/api/v1/me/avatar' : null, system_role: user.system_role, status: user.status, email_verified_at: user.email_verified_at?.toISOString() ?? null, version: user.version, google_linked: user.google_linked === true, has_password: user.has_password === true };
  }

  private async userById(userId: string, withLink = false): Promise<User> {
    const { rows } = await this.db.query<User>(`SELECT id,email,full_name,avatar_object_key,system_role,status,email_verified_at,version${withLink ? ', ' + loginMethodsSql : ''} FROM users WHERE id=$1`, [userId]);
    if (!rows[0]) return fail('UNAUTHENTICATED', 401);
    return rows[0];
  }

  private async issueEmail(client: PoolClient, user: User, purpose: 'VERIFY_EMAIL' | 'RESET_PASSWORD', actorId: string | null, throttled = purpose === 'RESET_PASSWORD' || actorId !== null): Promise<void> {
    // Callers hold the user row lock. Throttle by recipient even if requests arrive
    // from different addresses. Keep both the response and prior valid code intact.
    if (this.publicDeployment && throttled) {
      const recent = await client.query(
        `SELECT 1 FROM one_time_tokens WHERE user_id=$1 AND purpose=$2
         AND created_at > now() - interval '1 hour'
         HAVING count(*) >= 5 OR max(created_at) > now() - interval '60 seconds'`,
        [user.id, purpose],
      );
      if (recent.rowCount) return;
    }
    const token = newSecret();
    const code = newEmailCode();
    const tokenId = randomUUID();
    const expires = new Date(Date.now() + (purpose === 'VERIFY_EMAIL' ? 24 * 3600_000 : 30 * 60_000));
    await client.query('UPDATE one_time_tokens SET revoked_at=now(), delivery_token_ciphertext=NULL WHERE user_id=$1 AND purpose=$2 AND used_at IS NULL AND revoked_at IS NULL', [user.id, purpose]);
    await client.query('INSERT INTO one_time_tokens(id,user_id,purpose,token_hash,expires_at,delivery_token_ciphertext,delivery_token_expires_at,code_hash) VALUES($1,$2,$3,$4,$5,$6,$5,$7)', [tokenId, user.id, purpose, digest(token), expires, this.crypto.encrypt(sealDelivery(token, code)), emailCodeHash(purpose, user.id, code)]);
    const eventId = randomUUID();
    const occurredAt = new Date().toISOString();
    const envelope = parseEventForPublish({
      event_id: eventId, event_type: 'AccountEmailRequested', schema_version: 1, occurred_at: occurredAt,
      producer: 'Identity', aggregate_type: 'User', aggregate_id: user.id, aggregate_version: user.version,
      correlation_id: currentCorrelationId() ?? randomUUID(), causation_id: null, operation_id: null, trip_id: null,
      actor_user_id: actorId, system_actor: actorId ? null : 'Identity',
      payload: { user_id: user.id, token_id: tokenId, purpose },
    });
    await client.query(`INSERT INTO outbox_events(event_id,event_type,schema_version,aggregate_id,aggregate_version,correlation_id,payload,aggregate_type,producer,occurred_at,actor_user_id,system_actor)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`, [eventId, envelope.event_type, 1, user.id, user.version, envelope.correlation_id, JSON.stringify(envelope.payload), 'User', 'Identity', occurredAt, actorId, actorId ? null : 'Identity']);
  }

  async register(input: Record<string, unknown>): Promise<void> {
    const email = normalizeEmail(input.email);
    if (this.registrationAllowlist && !this.registrationAllowlist.has(email)) return fail('PERMISSION_DENIED', 403);
    const name = validName(input.full_name);
    passwordPolicy(input.password);
    const passwordHash = await hashPassword(input.password);
    try {
      await this.db.withTransaction(async client => {
        const { rows } = await client.query<User>('INSERT INTO users(email,full_name) VALUES($1,$2) RETURNING id,email,full_name,avatar_object_key,system_role,status,email_verified_at,version', [email, name]);
        const user = rows[0]!;
        await client.query('INSERT INTO credentials(user_id,password_hash,password_changed_at) VALUES($1,$2,now())', [user.id, passwordHash]);
        await this.issueEmail(client, user, 'VERIFY_EMAIL', null);
      });
    } catch (error) {
      if ((error as { code?: string }).code !== '23505') throw error;
    }
  }

  async login(input: Record<string, unknown>, device?: string) {
    const email = normalizeEmail(input.email);
    if (typeof input.password !== 'string') return fail('UNAUTHENTICATED', 401);
    const { rows } = await this.db.query<User>('SELECT u.*,c.password_hash FROM users u JOIN credentials c ON c.user_id=u.id WHERE lower(u.email)=$1', [email]);
    const user = rows[0];
    const matches = await verifyPasswordOrDecoy(user?.password_hash, input.password);
    if (!user || !matches || user.status !== 'ACTIVE') return fail('UNAUTHENTICATED', 401);
    // Registration completes only after the emailed code or link is confirmed. Checked after
    // the password, so the answer never reveals whether an address is registered.
    if (!user.email_verified_at)
      return fail('EMAIL_VERIFICATION_REQUIRED', 403, 'Vui lòng nhập mã xác minh đã gửi tới email để hoàn tất đăng ký.');
    return this.db.withTransaction(async client => {
      const locked = await client.query<User>(lockProfileSql, [user.id]);
      const credential = await client.query<{ password_hash: string }>('SELECT password_hash FROM credentials WHERE user_id=$1', [user.id]);
      if (locked.rows[0]?.status !== 'ACTIVE' || credential.rows[0]?.password_hash !== user.password_hash) return fail('UNAUTHENTICATED', 401);
      if (!locked.rows[0].email_verified_at) return fail('EMAIL_VERIFICATION_REQUIRED', 403);
      return this.startSession(client, locked.rows[0], device);
    });
  }

  /** Opens a new 30-day refresh family. The caller holds the user row lock. */
  private async startSession(client: PoolClient, user: User, device?: string) {
    const familyId = randomUUID();
    const sessionId = randomUUID();
    const refresh = newSecret();
    const expires = new Date(Date.now() + 30 * 24 * 3600_000);
    await client.query('INSERT INTO refresh_sessions(id,user_id,family_id,token_hash,expires_at,device_label) VALUES($1,$2,$3,$4,$5,$6)', [sessionId, user.id, familyId, digest(refresh), expires, device?.slice(0,80) ?? null]);
    return { session_id: sessionId, access_token: this.crypto.access(user.id, familyId, user.system_role), refresh_token: refresh, token_type: 'Bearer', expires_in: 900, profile: this.projection(user) };
  }

  private async exchangeGoogle(input: Record<string, unknown>) {
    if (!this.google) return fail('RESOURCE_NOT_FOUND', 404);
    validateGoogleOAuthInput(input, this.googleRedirectUris);
    const identity = await this.google.exchange(input.code, input.code_verifier, input.redirect_uri);
    if (!identity.emailVerified || !identity.sub) return fail('UNAUTHENTICATED', 401);
    return identity;
  }

  async googleLogin(input: Record<string, unknown>, device?: string) {
    // Finish the external exchange before acquiring database locks.
    const identity = await this.exchangeGoogle(input);
    const email = normalizeEmail(identity.email);
    let name: string;
    try { name = validName(identity.name); }
    catch { name = email.slice(0, email.indexOf('@')).slice(0, 150); }
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        return await this.db.withTransaction(async client => {
          // Use one snapshot so a concurrent first login cannot look like an unrelated email collision.
          const existing = (await client.query<User & { linked: boolean }>(
            `WITH linked AS (SELECT user_id FROM oauth_accounts WHERE provider='google' AND provider_user_id=$1)
             SELECT u.*, EXISTS(SELECT 1 FROM linked) AS linked, EXISTS(SELECT 1 FROM credentials WHERE user_id=u.id) AS has_password FROM users u
             WHERE u.id=COALESCE((SELECT user_id FROM linked), (SELECT id FROM users WHERE lower(email)=$2))
             FOR UPDATE OF u`, [identity.sub, email],
          )).rows[0];
          if (existing?.linked) {
            if (existing.status !== 'ACTIVE') return fail('UNAUTHENTICATED', 401);
            await client.query("UPDATE oauth_accounts SET provider_email=$2,updated_at=now() WHERE provider='google' AND provider_user_id=$1", [identity.sub, email]);
            return this.startSession(client, { ...existing, google_linked: true }, device);
          }
          if (existing) return fail('STATE_CONFLICT', 409, undefined, { reason: 'GOOGLE_LINK_REQUIRED' });
          if (this.registrationAllowlist && !this.registrationAllowlist.has(email)) return fail('PERMISSION_DENIED', 403);
          const user = (await client.query<User>('INSERT INTO users(email,full_name,email_verified_at) VALUES($1,$2,now()) RETURNING *', [email, name])).rows[0]!;
          await client.query("INSERT INTO oauth_accounts(user_id,provider,provider_user_id,provider_email) VALUES($1,'google',$2,$3)", [user.id, identity.sub, email]);
          return this.startSession(client, { ...user, google_linked: true }, device);
        });
      } catch (error) {
        if ((error as { code?: string }).code !== '23505') throw error;
      }
    }
    return fail('STATE_CONFLICT', 409);
  }

  private async activeSessionUser(client: PoolClient, userId: string, familyId: string) {
    const user = (await client.query<User>(lockProfileSql, [userId])).rows[0];
    const { rows } = await client.query<{ ok: boolean }>(activeFamilySql, [userId, familyId]);
    if (!user || user.status !== 'ACTIVE' || !rows[0]?.ok) return fail('UNAUTHENTICATED', 401);
    return user;
  }

  async reauthenticate(userId: string, familyId: string, input: Record<string, unknown>) {
    const keys = Object.keys(input).sort().join();
    const passwordMethod = keys === 'password';
    if (!passwordMethod && keys !== 'code_verifier,google_code,redirect_uri') return fail('VALIDATION_FAILED', 400);
    let passwordHash: string | undefined;
    let googleSub: string | undefined;
    if (passwordMethod) {
      if (typeof input.password !== 'string') return fail('VALIDATION_FAILED', 400);
      passwordHash = (await this.db.query<{ password_hash: string }>('SELECT password_hash FROM credentials WHERE user_id=$1', [userId])).rows[0]?.password_hash;
      if (!passwordHash) return fail('UNAUTHENTICATED', 401, undefined, passwordNotSet);
      if (!(await verifyPassword(passwordHash, input.password))) return fail('UNAUTHENTICATED', 401);
    } else {
      googleSub = (await this.exchangeGoogle({ code: input.google_code, code_verifier: input.code_verifier, redirect_uri: input.redirect_uri })).sub;
    }
    return this.db.withTransaction(async client => {
      await this.activeSessionUser(client, userId, familyId);
      if (passwordMethod) {
        const current = (await client.query<{ password_hash: string }>('SELECT password_hash FROM credentials WHERE user_id=$1', [userId])).rows[0];
        if (current?.password_hash !== passwordHash) return fail('UNAUTHENTICATED', 401);
      } else {
        const linked = (await client.query<{ provider_user_id: string }>("SELECT provider_user_id FROM oauth_accounts WHERE user_id=$1 AND provider='google'", [userId])).rows[0];
        if (!linked || linked.provider_user_id !== googleSub) return fail('UNAUTHENTICATED', 401);
      }
      return this.crypto.reauth(userId, familyId);
    });
  }

  private reauthClaim(userId: string, familyId: string, token: unknown) {
    const claim = typeof token === 'string' ? this.crypto.verifyReauth(token) : null;
    if (!claim || claim.userId !== userId || claim.familyId !== familyId) return fail('UNAUTHENTICATED', 401);
    return claim;
  }

  async linkGoogle(userId: string, familyId: string, input: Record<string, unknown>) {
    if (!this.google) return fail('RESOURCE_NOT_FOUND', 404);
    const claim = this.reauthClaim(userId, familyId, input.reauthentication_token);
    const live = await this.db.query<{ ok: boolean }>("SELECT EXISTS(SELECT 1 FROM refresh_sessions s JOIN users u ON u.id=s.user_id WHERE s.user_id=$1 AND s.family_id=$2 AND s.revoked_at IS NULL AND s.replaced_by_session_id IS NULL AND s.expires_at>now() AND u.status='ACTIVE') AS ok", [userId, familyId]);
    if (!live.rows[0]?.ok) return fail('UNAUTHENTICATED', 401);
    const identity = await this.exchangeGoogle(input);
    try {
      return await this.db.withTransaction(async client => {
        const user = await this.activeSessionUser(client, userId, familyId);
        // A slow provider response must not extend the reauthentication lifetime.
        if (claim.expiresAt.getTime() <= Date.now()) return fail('UNAUTHENTICATED', 401);
        const conflict = await client.query("SELECT id FROM oauth_accounts WHERE provider='google' AND (provider_user_id=$1 OR user_id=$2)", [identity.sub, userId]);
        if (conflict.rows.length) return fail('STATE_CONFLICT', 409);
        await client.query("INSERT INTO oauth_accounts(user_id,provider,provider_user_id,provider_email) VALUES($1,'google',$2,$3)", [userId, identity.sub, identity.email]);
        return this.projection({ ...user, google_linked: true });
      });
    } catch (error) {
      if ((error as { code?: string }).code === '23505') return fail('STATE_CONFLICT', 409);
      throw error;
    }
  }

  async refresh(raw: unknown) {
    if (typeof raw !== 'string' || raw.length > 200) return fail('UNAUTHENTICATED', 401);
    const first = await this.db.query<Session>('SELECT * FROM refresh_sessions WHERE token_hash=$1', [digest(raw)]);
    const prior = first.rows[0];
    if (!prior) return fail('UNAUTHENTICATED', 401);
    const fresh = newSecret();
    const replacement = randomUUID();
    const outcome = await this.db.withTransaction(async client => {
      const user = (await client.query<User>(lockProfileSql, [prior.user_id])).rows[0];
      const current = (await client.query<Session>('SELECT * FROM refresh_sessions WHERE id=$1 FOR UPDATE', [prior.id])).rows[0];
      if (!user || !current) return null;
      if (current.replaced_by_session_id) {
        await client.query('UPDATE refresh_sessions SET revoked_at=COALESCE(revoked_at,now()) WHERE family_id=$1', [current.family_id]);
        return null;
      }
      if (current.revoked_at || current.expires_at <= new Date() || user.status !== 'ACTIVE') return null;
      await client.query('INSERT INTO refresh_sessions(id,user_id,family_id,token_hash,expires_at) VALUES($1,$2,$3,$4,$5)', [replacement, user.id, current.family_id, digest(fresh), current.expires_at]);
      await client.query('UPDATE refresh_sessions SET replaced_by_session_id=$2,revoked_at=now(),last_used_at=now() WHERE id=$1', [current.id, replacement]);
      return user;
    });
    if (!outcome) return fail('UNAUTHENTICATED', 401);
    return { session_id: replacement, access_token: this.crypto.access(outcome.id, prior.family_id, outcome.system_role), refresh_token: fresh, token_type: 'Bearer', expires_in: 900, profile: this.projection(outcome) };
  }

  async validateAccess(raw: unknown, allowUnverified = false): Promise<{ user: User; familyId: string; expiresAt: Date }> {
    if (typeof raw !== 'string') return fail('UNAUTHENTICATED', 401);
    const claim = this.crypto.verifyAccess(raw);
    if (!claim) return fail('UNAUTHENTICATED', 401);
    const user = await this.userById(claim.userId);
    if (user.status !== 'ACTIVE') return fail('UNAUTHENTICATED', 401);
    const { rows } = await this.db.query<{ ok: boolean }>(activeFamilySql, [user.id, claim.familyId]);
    if (!rows[0]?.ok) return fail('UNAUTHENTICATED', 401);
    if (this.publicDeployment && !allowUnverified && !user.email_verified_at)
      return fail('EMAIL_VERIFICATION_REQUIRED', 403, 'Vui lòng xác minh email để tiếp tục.');
    return { user, familyId: claim.familyId, expiresAt: claim.expiresAt };
  }

  async profile(userId: string) { return this.projection(await this.userById(userId, true)); }

  async updateProfile(userId: string, input: Record<string, unknown>) {
    if (!Number.isInteger(input.expected_version) || Number(input.expected_version) < 1) return fail('VALIDATION_FAILED', 400);
    const fields: string[] = [];
    const values: unknown[] = [];
    if ('full_name' in input) { fields.push(`full_name=$${values.length + 1}`); values.push(validName(input.full_name)); }
    if ('avatar_object_key' in input) {
      if (input.avatar_object_key !== null && (typeof input.avatar_object_key !== 'string' || !input.avatar_object_key.startsWith(`users/${userId}/avatars/`))) return fail('VALIDATION_FAILED', 400);
      fields.push(`avatar_object_key=$${values.length + 1}`); values.push(input.avatar_object_key);
    }
    if (!fields.length) return fail('VALIDATION_FAILED', 400);
    values.push(userId, input.expected_version);
    const { rows } = await this.db.query<User>(`UPDATE users SET ${fields.join(',')},version=version+1,updated_at=now() WHERE id=$${values.length - 1} AND version=$${values.length} RETURNING *, ${loginMethodsSql}`, values);
    if (!rows[0]) return fail('VERSION_CONFLICT', 409);
    return this.projection(rows[0]);
  }

  async emailVerification(userId: string) {
    await this.db.withTransaction(async client => {
      const user = (await client.query<User>('SELECT * FROM users WHERE id=$1 FOR UPDATE', [userId])).rows[0];
      if (!user || user.status !== 'ACTIVE') return fail('UNAUTHENTICATED', 401);
      if (!user.email_verified_at) await this.issueEmail(client, user, 'VERIFY_EMAIL', userId);
    });
  }

  /**
   * Signed-out resend for an account that registered but has not verified yet. The same
   * 202 is returned for unknown, verified or locked emails, and the recipient is throttled.
   */
  async requestEmailVerification(emailInput: unknown) {
    const email = normalizeEmail(emailInput);
    await this.db.withTransaction(async client => {
      const user = (await client.query<User>('SELECT * FROM users WHERE lower(email)=$1 FOR UPDATE', [email])).rows[0];
      if (user?.status === 'ACTIVE' && !user.email_verified_at)
        await this.issueEmail(client, user, 'VERIFY_EMAIL', null, true);
    });
  }

  async resetRequest(emailInput: unknown) {
    const email = normalizeEmail(emailInput);
    await this.db.withTransaction(async client => {
      const user = (await client.query<User>('SELECT * FROM users WHERE lower(email)=$1 FOR UPDATE', [email])).rows[0];
      if (user?.status === 'ACTIVE') await this.issueEmail(client, user, 'RESET_PASSWORD', null);
    });
  }

  private async consumeToken(raw: unknown, purpose: 'VERIFY_EMAIL' | 'RESET_PASSWORD', newPassword?: string) {
    if (typeof raw !== 'string' || raw.length > 200) return fail('VALIDATION_FAILED', 400);
    const found = (await this.db.query<OneTime>('SELECT * FROM one_time_tokens WHERE token_hash=$1 AND purpose=$2', [digest(raw), purpose])).rows[0];
    if (!found) return fail('VALIDATION_FAILED', 400);
    const newHash = newPassword === undefined ? null : await hashPassword(newPassword);
    await this.db.withTransaction(async client => {
      const user = (await client.query<User>('SELECT * FROM users WHERE id=$1 FOR UPDATE', [found.user_id])).rows[0];
      const token = (await client.query<OneTime>('SELECT * FROM one_time_tokens WHERE id=$1 FOR UPDATE', [found.id])).rows[0];
      if (!user || !token || token.used_at || token.revoked_at || token.expires_at <= new Date() || user.status !== 'ACTIVE') return fail('VALIDATION_FAILED', 400);
      await this.applyToken(client, user, token, purpose, newHash);
    });
  }

  /**
   * Email + 6-digit code path. Every miss answers the same 400 so the endpoint
   * reveals neither whether the email exists nor whether a code was issued.
   */
  private async consumeCode(emailInput: unknown, codeInput: unknown, purpose: Purpose, newPassword?: string) {
    if (typeof codeInput !== 'string' || !/^[0-9]{6}$/.test(codeInput)) return fail('VALIDATION_FAILED', 400);
    const email = normalizeEmail(emailInput);
    const newHash = newPassword === undefined ? null : await hashPassword(newPassword);
    // A wrong guess must be committed even though the request fails.
    const accepted = await this.db.withTransaction(async client => {
      const user = (await client.query<User>('SELECT * FROM users WHERE lower(email)=$1 FOR UPDATE', [email])).rows[0];
      if (!user || user.status !== 'ACTIVE') return false;
      const token = (await client.query<OneTime>(
        'SELECT * FROM one_time_tokens WHERE user_id=$1 AND purpose=$2 AND code_hash IS NOT NULL AND used_at IS NULL AND revoked_at IS NULL ORDER BY created_at DESC LIMIT 1 FOR UPDATE',
        [user.id, purpose],
      )).rows[0];
      if (!token || token.expires_at <= new Date() || token.failed_attempts >= MAX_CODE_ATTEMPTS) return false;
      if (!emailCodeMatches(token.code_hash!, purpose, user.id, codeInput)) {
        const attempts = token.failed_attempts + 1;
        await client.query(
          attempts >= MAX_CODE_ATTEMPTS
            ? 'UPDATE one_time_tokens SET failed_attempts=$2,revoked_at=now(),delivery_token_ciphertext=NULL WHERE id=$1'
            : 'UPDATE one_time_tokens SET failed_attempts=$2 WHERE id=$1',
          [token.id, attempts],
        );
        return false;
      }
      await this.applyToken(client, user, token, purpose, newHash);
      return true;
    });
    if (!accepted) fail('VALIDATION_FAILED', 400);
  }

  private async applyToken(client: PoolClient, user: User, token: OneTime, purpose: Purpose, newHash: string | null) {
    await client.query('UPDATE one_time_tokens SET used_at=now(),delivery_token_ciphertext=NULL WHERE id=$1', [token.id]);
    if (purpose === 'VERIFY_EMAIL') await client.query('UPDATE users SET email_verified_at=COALESCE(email_verified_at,now()),version=version+1,updated_at=now() WHERE id=$1', [user.id]);
    else {
      await client.query('INSERT INTO credentials(user_id,password_hash,password_changed_at) VALUES($1,$2,now()) ON CONFLICT (user_id) DO UPDATE SET password_hash=EXCLUDED.password_hash,password_changed_at=now(),updated_at=now()', [user.id, newHash]);
      await client.query('UPDATE refresh_sessions SET revoked_at=COALESCE(revoked_at,now()) WHERE user_id=$1', [user.id]);
      await client.query("UPDATE one_time_tokens SET revoked_at=COALESCE(revoked_at,now()),delivery_token_ciphertext=NULL WHERE user_id=$1 AND purpose='RESET_PASSWORD' AND id<>$2 AND used_at IS NULL", [user.id, token.id]);
    }
  }

  /** Accepts {token} (email link) or {email, code} (code typed in the app). */
  confirmEmail(input: Record<string, unknown>) {
    return 'token' in input
      ? this.consumeToken(input.token, 'VERIFY_EMAIL')
      : this.consumeCode(input.email, input.code, 'VERIFY_EMAIL');
  }
  resetPassword(input: Record<string, unknown>) {
    const password = input.new_password;
    passwordPolicy(password);
    return 'token' in input
      ? this.consumeToken(input.token, 'RESET_PASSWORD', password)
      : this.consumeCode(input.email, input.code, 'RESET_PASSWORD', password);
  }

  /**
   * First password of an account that has none (created with Google). An access token alone is not
   * enough: the caller proves the linked Google login again and sends that reauthentication token.
   * The other proof, a code sent to the account's email, is the existing password reset.
   */
  async setFirstPassword(userId: string, familyId: string, reauthentication: unknown, next: unknown) {
    const claim = this.reauthClaim(userId, familyId, reauthentication);
    passwordPolicy(next);
    const nextHash = await hashPassword(next);
    await this.db.withTransaction(async client => {
      await this.activeSessionUser(client, userId, familyId);
      if (claim.expiresAt.getTime() <= Date.now()) return fail('UNAUTHENTICATED', 401);
      // Never replaces a password: whoever has one must use it, or reset it by email.
      const created = await client.query('INSERT INTO credentials(user_id,password_hash,password_changed_at) VALUES($1,$2,now()) ON CONFLICT (user_id) DO NOTHING RETURNING user_id', [userId, nextHash]);
      if (!created.rows.length) return fail('STATE_CONFLICT', 409, 'Tài khoản đã có mật khẩu. Hãy dùng chức năng đổi mật khẩu.', { reason: 'PASSWORD_ALREADY_SET' });
      await this.revokeAfterPasswordChange(client, userId);
    });
  }

  private async revokeAfterPasswordChange(client: PoolClient, userId: string) {
    await client.query('UPDATE refresh_sessions SET revoked_at=COALESCE(revoked_at,now()) WHERE user_id=$1', [userId]);
    await client.query("UPDATE one_time_tokens SET revoked_at=COALESCE(revoked_at,now()),delivery_token_ciphertext=NULL WHERE user_id=$1 AND purpose='RESET_PASSWORD' AND used_at IS NULL", [userId]);
  }

  async changePassword(userId: string, current: unknown, next: unknown) {
    passwordPolicy(next);
    if (typeof current !== 'string') return fail('UNAUTHENTICATED', 401);
    const existing = (await this.db.query<{ password_hash: string }>('SELECT password_hash FROM credentials WHERE user_id=$1', [userId])).rows[0];
    // Only the signed-in owner gets here, so the reason tells nobody else about the account.
    if (!existing) return fail('UNAUTHENTICATED', 401, 'Tài khoản chưa có mật khẩu. Hãy đặt mật khẩu lần đầu.', passwordNotSet);
    if (!(await verifyPassword(existing.password_hash, current))) return fail('UNAUTHENTICATED', 401);
    const nextHash = await hashPassword(next);
    await this.db.withTransaction(async client => {
      await client.query('SELECT id FROM users WHERE id=$1 FOR UPDATE', [userId]);
      const credential = (await client.query<{ password_hash: string }>('SELECT password_hash FROM credentials WHERE user_id=$1 FOR UPDATE', [userId])).rows[0];
      if (credential?.password_hash !== existing.password_hash) return fail('UNAUTHENTICATED', 401);
      await client.query('UPDATE credentials SET password_hash=$2,password_changed_at=now(),updated_at=now() WHERE user_id=$1', [userId, nextHash]);
      await this.revokeAfterPasswordChange(client, userId);
    });
  }

  async sessions(userId: string, limit: number, cursor?: string) {
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) return fail('VALIDATION_FAILED', 400);
    let olderAt: string | null = null; let olderId: string | null = null;
    if (cursor) {
      try { [olderAt, olderId] = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as [string, string]; }
      catch { return fail('VALIDATION_FAILED', 400); }
      if (!olderAt || !olderId || !uuid.test(olderId) || Number.isNaN(Date.parse(olderAt))) return fail('VALIDATION_FAILED', 400);
    }
    const { rows } = await this.db.query<{ id: string; created_at: Date; last_used_at: Date | null; expires_at: Date; revoked_at: Date | null }>(`SELECT id,created_at,last_used_at,expires_at,revoked_at FROM refresh_sessions WHERE user_id=$1 AND replaced_by_session_id IS NULL AND revoked_at IS NULL AND expires_at>now() AND ($2::timestamptz IS NULL OR (created_at,id)<($2::timestamptz,$3::uuid)) ORDER BY created_at DESC,id DESC LIMIT $4`, [userId, olderAt, olderId, limit + 1]);
    const shown = rows.slice(0, limit);
    const last = shown.at(-1);
    return { items: shown, next_cursor: rows.length > limit && last ? Buffer.from(JSON.stringify([last.created_at.toISOString(), last.id])).toString('base64url') : null };
  }

  async revokeSession(userId: string, sessionId: unknown) {
    if (typeof sessionId !== 'string' || !uuid.test(sessionId)) return fail('VALIDATION_FAILED', 400);
    await this.db.withTransaction(async client => {
      await client.query('SELECT id FROM users WHERE id=$1 FOR UPDATE', [userId]);
      const row = (await client.query<{ family_id: string }>('SELECT family_id FROM refresh_sessions WHERE user_id=$1 AND id=$2', [userId, sessionId])).rows[0];
      if (!row) return fail('RESOURCE_NOT_FOUND', 404);
      await client.query('UPDATE refresh_sessions SET revoked_at=COALESCE(revoked_at,now()) WHERE family_id=$1 AND user_id=$2', [row.family_id, userId]);
    });
  }

  async profiles(userIds: unknown, includeAvatarVersion = false) {
    if (!Array.isArray(userIds) || userIds.length > 100 || userIds.some(id => typeof id !== 'string' || !uuid.test(id))) return fail('VALIDATION_FAILED', 400);
    const { rows } = await this.db.query<{ id: string; full_name: string; avatar_version: number | null }>(
      `SELECT id, full_name, CASE WHEN $2 AND status='ACTIVE' AND avatar_object_key IS NOT NULL
        THEN version END AS avatar_version FROM users WHERE id=ANY($1::uuid[]) AND status<>'ANONYMIZED'`,
      [userIds, includeAvatarVersion],
    );
    return { profiles: rows.map(user => ({
      id: user.id, display_name: user.full_name,
      ...(user.avatar_version ? { avatar_version: user.avatar_version } : {}),
    })) };
  }
  async invitationIdentity(input: { user_id?: string; email?: string }) {
    if ((input.user_id !== undefined) === (input.email !== undefined)) throw new IdentityError('VALIDATION_FAILED', 400);
    if (input.user_id !== undefined && !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(input.user_id)) throw new IdentityError('VALIDATION_FAILED', 400);
    const value = input.email === undefined ? input.user_id : normalizeEmail(input.email);
    const { rows } = await this.db.query<User>(`SELECT id,email,status,email_verified_at FROM users WHERE ${input.email === undefined ? 'id=$1' : 'lower(btrim(email))=$1'}`, [value]);
    const user = rows[0];
    if (!user) return { found: false, user_id: '', normalized_email: '', status: 0 };
    return {
      found: true, user_id: user.id, normalized_email: user.email.trim().toLowerCase(),
      status: user.status === 'ACTIVE' ? 1 : user.status === 'LOCKED' ? 2 : user.status === 'DELETION_PENDING' ? 3 : 4,
      email_verified_at: user.email_verified_at ? { seconds: String(Math.floor(new Date(user.email_verified_at).getTime() / 1000)), nanos: 0 } : undefined,
    };
  }

  async emailDelivery(tokenId: unknown) {
    if (typeof tokenId !== 'string' || !uuid.test(tokenId)) return { valid: false };
    const { rows } = await this.db.query<OneTime & { recipient_email: string; status: string }>('SELECT t.*,u.email AS recipient_email,u.status FROM one_time_tokens t JOIN users u ON u.id=t.user_id WHERE t.id=$1', [tokenId]);
    const token = rows[0];
    if (token && token.expires_at <= new Date() && token.delivery_token_ciphertext) {
      await this.db.query('UPDATE one_time_tokens SET delivery_token_ciphertext=NULL WHERE id=$1 AND expires_at<=now()', [token.id]);
    }
    if (!token || token.status !== 'ACTIVE' || token.used_at || token.revoked_at || token.expires_at <= new Date() || !token.delivery_token_ciphertext) return { valid: false };
    const { token: raw, code } = openDelivery(this.crypto.decrypt(token.delivery_token_ciphertext));
    const route = token.purpose === 'VERIFY_EMAIL' ? 'verify' : 'reset';
    return { valid: true, delivery: { user_id: token.user_id, recipient_email: token.recipient_email, purpose: token.purpose === 'VERIFY_EMAIL' ? 1 : 2, one_time_link: `${this.linkBase}${this.linkPaths[route]}?token=${encodeURIComponent(raw)}`, expires_at: { seconds: String(Math.floor(token.expires_at.getTime() / 1000)), nanos: 0 }, code: code ?? '' } };
  }

  async cleanupExpiredTokens() {
    await this.db.query('UPDATE one_time_tokens SET delivery_token_ciphertext=NULL WHERE expires_at<=now() AND delivery_token_ciphertext IS NOT NULL');
  }
}
