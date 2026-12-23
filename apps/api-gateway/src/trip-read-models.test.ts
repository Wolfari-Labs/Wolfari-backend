import { describe, expect, it } from 'vitest';
import { RequestError } from './trip-http';
import { draftRequest, projectDraft, projectRecap, projectStats, projectTrip } from './trip-proxy';

const id = '10000000-0000-4000-8000-000000000001';
const time = { seconds: '1798000000' };

describe('Gateway projections of Trip read models', () => {
  it('N4: keeps plan editing and inviting apart', () => {
    const trip = (permissions: object) =>
      projectTrip({
        id,
        name: 'Huế',
        start_at: time,
        end_at: time,
        timezone: 'Asia/Ho_Chi_Minh',
        lifecycle: 1,
        plan_edit_policy: 3,
        plan_version: 1,
        membership_revision: 1,
        export_revision: 1,
        current_membership: { id, trip_id: id, user_id: id, role: 2, joined_at: time },
        permissions: { can_read: true, can_update: false, ...permissions },
      }).permissions;
    expect(trip({ can_edit_plan: true })).toEqual({
      can_read: true,
      can_update: false,
      can_invite: false,
      can_edit_plan: true,
    });
    expect(trip({})).toMatchObject({ can_invite: false, can_edit_plan: false });
  });
  it('C1: an omitted confirmation stays null while an omitted total is 0', () => {
    expect(
      projectRecap({ trip_id: id, phase: 'ENDED', packing_planned: 3, packing_confirmed: 0 }),
    ).toEqual({
      trip_id: id,
      phase: 'ENDED',
      activities: { planned: 0, confirmed: null },
      places: { planned: 0, confirmed: null, without_activity: 0 },
      packing: { planned: 3, confirmed: 0 },
      members: { current: 0, left: 0, total: 0 },
    });
    expect(() => projectRecap({ trip_id: id, phase: 'LATER' })).toThrow();
  });
  it('K3: fills the counters protobuf leaves out', () => {
    expect(projectStats({ total: 21, completed: 21, days_travelled: 40 })).toEqual({
      total: 21,
      upcoming: 0,
      ongoing: 0,
      completed: 21,
      archived: 0,
      days_travelled: 40,
    });
  });
  it('T2: reads an empty draft and validates a save', () => {
    expect(projectDraft({})).toEqual({ names: [], version: 0, updated_at: null });
    expect(draftRequest({ names: [' Huế '], expected_version: 0 })).toEqual({
      names: ['Huế'],
      expected_version: 0,
    });
    for (const bad of [
      { names: ['Huế'] },
      { names: [''], expected_version: 0 },
      { names: 'Huế', expected_version: 0 },
      { names: [], expected_version: -1 },
      { names: [], expected_version: 0, selection_token: 'x' },
    ])
      expect(() => draftRequest(bad)).toThrow(RequestError);
  });
});
