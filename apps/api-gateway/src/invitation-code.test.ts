import { describe, expect, it } from 'vitest';
import { status } from '@grpc/grpc-js';
import { countsAsCodeMiss, joinCode } from './invitation-proxy';

describe('invitation join code input', () => {
  it('normalizes typed codes the same way Trip does', () => {
    expect(joinCode('k7pq-4m2x')).toBe('K7PQ4M2X');
    expect(joinCode('K7PQ 4M2X')).toBe('K7PQ4M2X');
    expect(joinCode('O1IL-ABCD')).toBe('0111ABCD');
  });
  it('rejects tokens, wrong lengths and excluded letters', () => {
    for (const bad of ['inv1_x', 'K7PQ4M2', 'K7PQ-4M2U', 'x'.repeat(40), 7, undefined])
      expect(joinCode(bad)).toBeUndefined();
  });
  it('spends the guessing budget on closed invitations as well as unknown codes', () => {
    const conflict = (reason?: string) => ({
      code: status.FAILED_PRECONDITION,
      details: JSON.stringify({ code: 'STATE_CONFLICT', details: reason ? { reason } : null }),
    });
    expect(countsAsCodeMiss({ code: status.NOT_FOUND })).toBe(true);
    for (const reason of ['INVITATION_EXPIRED', 'INVITATION_REVOKED', 'INVITATION_USED_UP'])
      expect(countsAsCodeMiss(conflict(reason))).toBe(true);
    for (const cause of [
      conflict('ALREADY_MEMBER'),
      conflict(),
      { code: status.UNAVAILABLE },
      new Error('x'),
    ])
      expect(countsAsCodeMiss(cause)).toBe(false);
  });
});
