import { generateKeyPairSync } from 'node:crypto';
import { ConfigService } from '@nestjs/config';
import type { DatabaseProvider } from '@wolfari/database';
import { describe, expect, it, vi } from 'vitest';
import { IdentityService } from './identity.service';
import { IdentityGrpcController } from './identity.grpc';
import { Metadata, status } from '@grpc/grpc-js';
import { RpcException } from '@nestjs/microservices';

describe('Identity trial registration at the service boundary', () => {
  it('requires explicit public registration and a verified business session in production', async () => {
    const pair = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const config = new ConfigService({
      NODE_ENV: 'production',
      WOLFARI_DEPLOYMENT_PROFILE: 'single-host-production',
      IDENTITY_REGISTRATION_MODE: 'closed',
      IDENTITY_LINK_BASE_URL: 'https://wolfari.thepiece.io.vn',
      IDENTITY_TOKEN_KEY: 'a'.repeat(64),
      IDENTITY_ACCESS_PRIVATE_KEY: pair.privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64'),
      IDENTITY_ACCESS_PUBLIC_KEY: pair.publicKey.export({ type: 'spki', format: 'der' }).toString('base64'),
      GATEWAY_IDENTITY_SECRET: 'x'.repeat(32),
    });
    const member = { id: '10000000-0000-4000-8000-000000000001', status: 'ACTIVE', email_verified_at: null as Date | null };
    const query = vi.fn(async (sql: string) => ({
      rows: sql.includes('refresh_sessions') ? [{ ok: true }] : [member],
    }));
    const withTransaction = vi.fn().mockRejectedValueOnce(new Error('TEST_DB_REACHED'));
    const db = { query, withTransaction } as unknown as DatabaseProvider;
    const registration = { email: 'tester@example.com', full_name: 'Tester', password: 'Unit-test-2026!' };
    await expect(new IdentityService(db, config).register(registration)).rejects.toMatchObject({ status: 403 });
    expect(withTransaction).not.toHaveBeenCalled();
    config.set('IDENTITY_REGISTRATION_MODE', 'public');
    const service = new IdentityService(db, config);
    await expect(service.register(registration)).rejects.toThrow('TEST_DB_REACHED');
    const access = service.crypto.access(member.id, '30000000-0000-4000-8000-000000000003', 'USER');
    await expect(service.validateAccess(access, true)).resolves.toMatchObject({ user: member });
    await expect(service.validateAccess(access)).rejects.toMatchObject({
      status: 403, code: 'EMAIL_VERIFICATION_REQUIRED',
    });
    const headers = new Metadata();
    headers.set('x-caller-service', 'ApiGateway');
    headers.set('x-service-secret', 'x'.repeat(32));
    headers.set('x-correlation-id', '20000000-0000-4000-8000-000000000002');
    const controller = new IdentityGrpcController(service, config, {} as never, {} as never);
    const request = { access_token: access };
    const result = await controller.validateSession(request, headers).catch((err: RpcException) => err.getError());
    expect(result).toEqual({ code: status.PERMISSION_DENIED, message: 'EMAIL_VERIFICATION_REQUIRED' });
    member.email_verified_at = new Date();
    await expect(controller.validateSession(request, headers)).resolves.toMatchObject({ user_id: member.id });
    member.email_verified_at = null;
    const client = { query: vi.fn().mockResolvedValueOnce({rows:[member]}).mockResolvedValueOnce({rowCount:1}) };
    withTransaction.mockImplementationOnce(async (fn) => fn(client));
    await service.emailVerification(member.id);
    expect(client.query).toHaveBeenCalledTimes(2);
    expect(client.query.mock.calls[1]?.[0]).toContain('HAVING count(*)');
  });
  it('rejects non-allowlisted registration before DB/hash and normalizes allowed email', async () => {
    const pair = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const query = vi.fn();
    const withTransaction = vi.fn().mockRejectedValue(new Error('TEST_DB_REACHED'));
    const config = new ConfigService({
      NODE_ENV: 'production',
      IDENTITY_REGISTRATION_ALLOWLIST: 'ALICE@example.com',
      IDENTITY_LINK_BASE_URL: 'https://wolfari.thepiece.io.vn',
      IDENTITY_VERIFY_LINK_PATH: '/verify-email',
      IDENTITY_RESET_LINK_PATH: '/reset-password',
      IDENTITY_TOKEN_KEY: 'a'.repeat(64),
      IDENTITY_ACCESS_PRIVATE_KEY: pair.privateKey
        .export({ type: 'pkcs8', format: 'der' })
        .toString('base64'),
      IDENTITY_ACCESS_PUBLIC_KEY: pair.publicKey
        .export({ type: 'spki', format: 'der' })
        .toString('base64'),
    });
    const service = new IdentityService(
      { query, withTransaction } as unknown as DatabaseProvider,
      config,
    );
    await expect(service.register({ email: 'outsider@example.com' })).rejects.toMatchObject({
      code: 'PERMISSION_DENIED',
      status: 403,
    });
    expect(withTransaction).not.toHaveBeenCalled();
    await expect(
      service.register({
        email: ' Alice@Example.com ',
        full_name: 'Trial user',
        password: 'Trial-Password-2026!',
      }),
    ).rejects.toThrow('TEST_DB_REACHED');
    expect(withTransaction).toHaveBeenCalledOnce();
  });
});
