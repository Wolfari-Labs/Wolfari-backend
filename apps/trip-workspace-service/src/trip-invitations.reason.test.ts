import { describe, expect, it } from 'vitest';
import { closedReason } from './trip-invitations.service';

const me = '10000000-0000-4000-8000-000000000001';
const other = '10000000-0000-4000-8000-000000000002';

describe('T4: why an invitation is closed', () => {
  it.each([
    ['EXPIRED', null, false, 'INVITATION_EXPIRED'],
    ['REVOKED', other, false, 'INVITATION_REVOKED'],
    ['ACCEPTED', other, false, 'INVITATION_USED_UP'],
    ['ACCEPTED', me, true, 'NEW_INVITATION_REQUIRED'],
    ['DECLINED', me, false, 'INVITATION_DECLINED'],
    // Somebody else's refusal is not disclosed to the next person holding the link.
    ['DECLINED', other, false, 'INVITATION_USED_UP'],
  ])('%s resolved by %s (left before: %s) is %s', (status, resolved_by_user_id, left, reason) => {
    expect(closedReason({ status, resolved_by_user_id }, me, left)).toBe(reason);
  });
});
