import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  NOTIFICATION_DESTINATIONS,
  notificationTarget,
  type NotificationType,
} from './notification-target';

const trip = '22222222-2222-4222-8222-222222222222';
const source = '44444444-4444-4444-8444-444444444444';
const types = Object.keys(NOTIFICATION_DESTINATIONS) as NotificationType[];
const open = (type: string) => notificationTarget({ type, trip_id: trip, source_id: source });

describe('notification targets', () => {
  it('opens the screen each notification is about', () => {
    expect(Object.fromEntries(types.map((type) => [type, open(type)?.screen ?? null]))).toEqual({
      ACCOUNT_EMAIL: null,
      TRIP_INVITATION: 'MY_INVITATIONS',
      MEMBER_JOINED: 'TRIP_OVERVIEW',
      INVITATION_ACCEPTED: 'TRIP_MEMBERS',
      ACTIVITY_REMINDER: 'ITINERARY',
      PACKING_REMINDER: 'PACKING',
      DRESSCODE_CONFIRMED: 'DRESS_CODE',
      DRESSCODE_POLL_OPENED: 'DRESS_CODE',
      DRESSCODE_CANCELLED: 'DRESS_CODE',
      DRESSCODE_CONTEXT_CHANGED: 'DRESS_CODE',
      CONTRIBUTION_REQUESTED: 'FUND_CONTRIBUTIONS',
      CONTRIBUTION_REVIEW: 'FUND_CONTRIBUTIONS',
      CONTRIBUTION_CONFIRMED: 'FUND_CONTRIBUTIONS',
      CONTRIBUTION_REISSUED: 'FUND_CONTRIBUTIONS',
      CONTRIBUTION_DUE_SOON: 'FUND_CONTRIBUTIONS',
      CONTRIBUTION_OVERDUE: 'FUND_CONTRIBUTIONS',
      HOLDER_HANDOVER_REQUESTED: 'FUND_MANAGEMENT',
      HOLDER_HANDOVER_UPDATED: 'FUND_MANAGEMENT',
      CLOSURE_REQUESTED: 'FUND_CLOSURE',
      CLOSURE_PENDING: 'FUND_CLOSURE',
      PRICE_ALERT: 'PRICE_WATCH',
    });
    expect(open('PRICE_ALERT')).toEqual({
      screen: 'PRICE_WATCH',
      trip_id: trip,
      resource_type: 'PRICE_WATCH',
      resource_id: source,
    });
  });

  it('never carries a Trip or source ID for an invitation or a masked notification', () => {
    for (const type of types) {
      const masked = notificationTarget({ type, trip_id: null, source_id: null });
      if (type === 'TRIP_INVITATION') {
        expect(masked?.screen).toBe('MY_INVITATIONS');
        expect(open(type)).toEqual(masked);
        expect(JSON.stringify(open(type))).not.toMatch(new RegExp(`${trip}|${source}`));
      } else expect(masked).toBeNull();
    }
  });

  it('opens the reminded item, not the reminder', () => {
    const reminder = { type: 'ACTIVITY_REMINDER', trip_id: trip, source_id: source };
    const item = '66666666-6666-4666-8666-666666666666';
    expect(notificationTarget({ ...reminder, reminder_source_id: item })).toMatchObject({
      resource_type: 'ACTIVITY',
      resource_id: item,
    });
    expect(notificationTarget(reminder)).toMatchObject({ resource_type: null, resource_id: null });
  });

  it('has no target for an unknown type', () => {
    for (const type of ['PLAN_UPDATED', 'toString', '']) expect(open(type)).toBeNull();
  });

  it('covers every INSERT INTO notifications in this service', () => {
    const root = resolve(process.cwd(), 'apps/automation-service/src');
    const writers = readdirSync(root, { recursive: true, encoding: 'utf8' })
      .filter((file) => file.endsWith('.ts') && !file.endsWith('.test.ts'))
      .flatMap((file) =>
        readFileSync(resolve(root, file), 'utf8')
          .split('INSERT INTO notifications(')
          .slice(1)
          .map((rest) => ({ file, rest })),
      );
    expect(writers.length).toBeGreaterThanOrEqual(8);
    for (const { file, rest } of writers) {
      // The statement and its parameters, up to the end of the query call.
      const call = rest.slice(0, rest.search(/\r?\n\s*\);?\r?\n/));
      const literals = [...call.slice(0, call.indexOf('`')).matchAll(/'([A-Z][A-Z_]+)'/g)]
        .map((match) => match[1]!)
        .filter((value) => !['AVAILABLE', 'CREATED'].includes(value));
      for (const type of literals) expect(types, file).toContain(type);
      // A type passed as a parameter is checked by the compiler instead.
      if (!literals.length) expect(rest.slice(0, 4000), file).toContain('satisfies NotificationType');
    }
  });
});
