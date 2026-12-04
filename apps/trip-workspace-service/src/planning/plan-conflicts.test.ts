import { describe, expect, it } from 'vitest';
import {
  findConflicts,
  transferKey,
  transfersToCheck,
  type ConflictActivity,
  type ConflictLocation,
} from './plan-conflicts';

const zone = 'Asia/Ho_Chi_Minh';
let position = 0;
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
function activity(
  n: number,
  start: string | null,
  end: string | null,
  location: number | null = null,
  scheduled: string | null = null,
): ConflictActivity {
  position += 1;
  return {
    id: id(n),
    starts_at: start && `${start}+07:00`,
    ends_at: end && `${end}+07:00`,
    scheduled_date: scheduled,
    selected_location_id: location === null ? null : id(100 + location),
    position,
  };
}
const places: ConflictLocation[] = [
  { id: id(101), latitude: '16.0544', longitude: '108.2022' },
  { id: id(102), latitude: '15.8801', longitude: '108.3380' },
  { id: id(103), latitude: null, longitude: null },
];

describe('plan conflicts', () => {
  it('finds overlapping timed activities and how long they overlap', () => {
    const conflicts = findConflicts(
      [
        activity(1, '2027-07-12T09:00:00', '2027-07-12T11:00:00'),
        activity(2, '2027-07-12T10:30:00', '2027-07-12T12:00:00'),
        activity(3, '2027-07-12T12:00:00', '2027-07-12T13:00:00'),
        activity(4, null, null, null, '2027-07-12'),
      ],
      [],
      zone,
      new Map(),
    );
    expect(conflicts).toEqual([
      {
        kind: 'OVERLAP',
        plan_date: '2027-07-12',
        activity_ids: [id(1), id(2)],
        overlap_seconds: 1800,
      },
    ]);
  });

  it('asks only for short transfers between two known places', () => {
    const activities = [
      activity(1, '2027-07-12T08:00:00', '2027-07-12T09:00:00', 1),
      activity(2, '2027-07-12T09:15:00', '2027-07-12T10:00:00', 2),
      activity(3, '2027-07-12T10:10:00', '2027-07-12T11:00:00', 2),
      activity(4, '2027-07-12T11:10:00', '2027-07-12T12:00:00', 3),
      activity(5, '2027-07-12T18:00:00', '2027-07-12T19:00:00', 1),
    ];
    const transfers = transfersToCheck(activities, places, zone);
    expect(transfers.map((transfer) => [transfer.from, transfer.to, transfer.gapSeconds])).toEqual([
      [id(1), id(2), 900],
    ]);

    const travel = new Map([[transferKey(id(1), id(2)), 2400]]);
    expect(findConflicts(activities, places, zone, travel)).toEqual([
      {
        kind: 'TIGHT_TRANSFER',
        plan_date: '2027-07-12',
        activity_ids: [id(1), id(2)],
        gap_seconds: 900,
        travel_seconds: 2400,
      },
    ]);
    // Enough time to get there: no conflict.
    expect(
      findConflicts(activities, places, zone, new Map([[transferKey(id(1), id(2)), 600]])),
    ).toEqual([]);
  });

  it('flags a long day once, counting overlaps a single time', () => {
    const conflicts = findConflicts(
      [
        activity(1, '2027-07-12T06:00:00', '2027-07-12T12:00:00'),
        activity(2, '2027-07-12T11:00:00', '2027-07-12T15:00:00'),
        activity(3, '2027-07-12T16:00:00', '2027-07-12T20:00:00'),
      ],
      [],
      zone,
      new Map(),
    );
    expect(conflicts.find((conflict) => conflict.kind === 'LONG_DAY')).toEqual({
      kind: 'LONG_DAY',
      plan_date: '2027-07-12',
      activity_ids: [id(1), id(2), id(3)],
      planned_seconds: 13 * 3600,
    });
  });

  it('notes activities that run past midnight, but not ones ending at midnight', () => {
    const conflicts = findConflicts(
      [
        activity(1, '2027-07-12T22:00:00', '2027-07-13T01:00:00'),
        activity(2, '2027-07-13T20:00:00', '2027-07-14T00:00:00'),
      ],
      [],
      zone,
      new Map(),
    );
    expect(conflicts).toEqual([
      { kind: 'PAST_MIDNIGHT', plan_date: '2027-07-12', activity_ids: [id(1)] },
    ]);
  });
});
