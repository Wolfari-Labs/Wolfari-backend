import { randomUUID } from 'node:crypto';
import type { PoiCategory } from '@wolfari/common';
import { describe, expect, it } from 'vitest';
import { activityTypeFor, plannedType } from './dss-activity-type';
import { parseAutoRoute } from './dss-auto-input';
import { buildAutoPlan, type AutoActivity, type AutoPlace } from './dss-auto-plan';
import type { AccessRow } from './plan.projection';

const days = ['2027-01-15', '2027-01-16', '2027-01-17'];
const at = (date: string, clock: string) => new Date(`${date}T${clock}:00+07:00`).toISOString();
const trip = {
  start_at: at(days[0]!, '14:00'),
  end_at: at(days[2]!, '18:00'),
  timezone: 'Asia/Ho_Chi_Minh',
} as AccessRow;
const before = Date.parse('2027-01-01T00:00:00Z');

const place = (category: PoiCategory | null, located = true): AutoPlace => ({
  id: randomUUID(),
  category,
  located,
});
const activity = (over: Partial<AutoActivity> = {}): AutoActivity => ({
  id: randomUUID(),
  activity_type: 'OTHER',
  status: 'TODO',
  selected_location_id: null,
  starts_at: null,
  ends_at: null,
  scheduled_date: null,
  ...over,
});
const timed = (date: string, from: string, to: string, over: Partial<AutoActivity> = {}) =>
  activity({ starts_at: at(date, from), ends_at: at(date, to), ...over });
const plan = (
  auto: Record<string, unknown>,
  rows: { activities?: AutoActivity[]; places?: AutoPlace[] },
  now = before,
) =>
  buildAutoPlan(
    parseAutoRoute({ expected_plan_version: 3, auto }),
    trip,
    { activities: rows.activities ?? [], places: rows.places ?? [] },
    now,
  );
const poolIds = (built: ReturnType<typeof plan>) =>
  built.request.pool.map((item) =>
    'activity_id' in item ? item.activity_id : item.selected_location_id,
  );
const refusal = (reason: string) =>
  expect.objectContaining({ code: 'UNSUPPORTED_DSS_SCOPE', status: 422, details: { reason } });

describe('Auto plan request', () => {
  it('needs nothing but the plan version', () => {
    expect(parseAutoRoute({ expected_plan_version: 3, auto: {} })).toEqual({
      expected_plan_version: 3,
      travel_mode: 'DRIVING',
      auto: { day_start_minute: 480, day_end_minute: 1320, pace: 'BALANCED', meal_breaks: true },
    });
  });
  it.each([
    [{ expected_plan_version: 3, auto: {}, days: [] }, undefined],
    [{ expected_plan_version: 3, auto: {}, apply_mode: 'ORDER_AND_TIME' }, undefined],
    [{ expected_plan_version: 3, auto: null }, undefined],
    [{ expected_plan_version: 0, auto: {} }, undefined],
    [{ expected_plan_version: 3, travel_mode: 'BUS', auto: {} }, undefined],
    [{ expected_plan_version: 3, auto: { budget: 1 } }, undefined],
    [{ expected_plan_version: 3, auto: { pace: 'FAST' } }, 'INVALID_PACE'],
    [{ expected_plan_version: 3, auto: { meal_breaks: 'yes' } }, undefined],
    [{ expected_plan_version: 3, auto: { dates: [] } }, 'EMPTY_SCOPE'],
    [{ expected_plan_version: 3, auto: { dates: [days[0], days[0]] } }, 'DUPLICATE_REFERENCE'],
    [{ expected_plan_version: 3, auto: { day_start: '8:00' } }, 'INVALID_AVAILABLE_WINDOWS'],
    [
      { expected_plan_version: 3, auto: { day_start: '21:00', day_end: '08:00' } },
      'INVALID_AVAILABLE_WINDOWS',
    ],
    [{ expected_plan_version: 3, auto: { selected_location_ids: ['x'] } }, undefined],
  ])('refuses %j', (request, reason) => {
    expect(() => parseAutoRoute(request)).toThrow(
      expect.objectContaining({
        code: 'VALIDATION_FAILED',
        status: 400,
        ...(reason ? { details: { reason } } : {}),
      }),
    );
  });
});

describe('Defaults of an automatic plan', () => {
  it('cuts the first and last day to the trip, in local time', () => {
    const { request } = plan({}, { places: [place('beach')] });
    expect(request.days).toEqual([
      {
        date: days[0],
        window: { starts_at: at(days[0]!, '14:00'), ends_at: at(days[0]!, '22:00') },
      },
      {
        date: days[1],
        window: { starts_at: at(days[1]!, '08:00'), ends_at: at(days[1]!, '22:00') },
      },
      {
        date: days[2],
        window: { starts_at: at(days[2]!, '08:00'), ends_at: at(days[2]!, '18:00') },
      },
    ]);
  });
  it('plans what is left of a trip that has begun', () => {
    const now = Date.parse(at(days[1]!, '10:07'));
    const past = timed(days[1]!, '09:00', '10:30');
    const hall = place('museum');
    past.selected_location_id = hall.id;
    const { request } = plan({}, { places: [hall, place('beach')], activities: [past] }, now);
    expect(request.days.map((day) => day.date)).toEqual([days[1], days[2]]);
    expect(request.days[0]!.window.starts_at).toBe(at(days[1]!, '10:15'));
    // Already under way: it keeps its time.
    expect(request.fixed_day).toEqual([{ activity_id: past.id, date: days[1], movable: false }]);
  });
  it('schedules unused places and undated activities, in the order they were added', () => {
    const [beach, used, hotel, station, museum] = [
      place('beach'),
      place('temple'),
      place('accommodation'),
      place('transport_hub'),
      place('museum'),
    ];
    const visit = timed(days[1]!, '09:00', '10:00', { selected_location_id: used.id });
    const loose = activity({ selected_location_id: used.id });
    const done = activity({ status: 'COMPLETED' });
    const flight = activity({ activity_type: 'FLIGHT' });
    const built = plan(
      {},
      {
        places: [beach, used, hotel, station, museum],
        activities: [visit, loose, done, flight],
      },
    );
    expect(poolIds(built)).toEqual([loose.id, beach.id, museum.id]);
    expect(built.request).toMatchObject({
      kind: 'ASSIGN_DAYS',
      expected_plan_version: 3,
      base_location_id: hotel.id,
      baseline: { kind: 'CURRENT_PLAN' },
      fixed_day: [{ activity_id: visit.id, date: days[1], movable: true }],
    });
    expect(built.extras).toEqual({
      activities: [loose.id],
      locations: [beach.id, museum.id, hotel.id],
    });
  });
  it('takes a base only when there is no doubt about it', () => {
    const hotels = [place('accommodation'), place('accommodation')];
    const places = [...hotels, place('beach')];
    expect(plan({}, { places }).request.base_location_id).toBeNull();
    const chosen = { base_location_id: hotels[1]!.id };
    expect(plan(chosen, { places }).request.base_location_id).toBe(hotels[1]!.id);
    const single = [hotels[0]!, place('beach')];
    expect(
      plan({ base_location_id: null }, { places: single }).request.base_location_id,
    ).toBeNull();
    const unpinned = place('accommodation', false);
    expect(plan({}, { places: [unpinned, place('beach')] }).request.base_location_id).toBeNull();
    expect(() => plan({ base_location_id: unpinned.id }, { places: [unpinned] })).toThrow(
      expect.objectContaining({ details: { reason: 'BASE_NEEDS_LOCATION' } }),
    );
  });
  it('moves ordinary visits only, never what the group cannot or did not want to shift', () => {
    const spots = Array.from({ length: 6 }, () => place('attraction'));
    const hotel = place('accommodation');
    const visit = (from: string, to: string, i: number, over: Partial<AutoActivity> = {}) =>
      timed(days[1]!, from, to, { selected_location_id: spots[i]!.id, ...over });
    const free = visit('09:00', '10:00', 0);
    const done = visit('10:00', '11:00', 1, { status: 'COMPLETED' });
    const train = visit('11:00', '12:00', 2, { activity_type: 'TRANSPORT' });
    const checkIn = timed(days[1]!, '14:00', '14:30', { selected_location_id: hotel.id });
    const lateBar = visit('21:30', '22:30', 3);
    const lunch = timed(days[1]!, '12:00', '13:00', { activity_type: 'FOOD' });
    const stay = activity({
      selected_location_id: hotel.id,
      starts_at: at(days[0]!, '15:00'),
      ends_at: at(days[2]!, '11:00'),
    });
    const { fixed_day } = plan(
      {},
      {
        places: [...spots, hotel],
        activities: [free, done, train, checkIn, lateBar, lunch, stay],
      },
    ).request;
    const movable = new Map(fixed_day.map((item) => [item.activity_id, item.movable]));
    expect(movable).toEqual(
      new Map([
        [free.id, true],
        [done.id, false],
        [train.id, false],
        [checkIn.id, false],
        [lateBar.id, false],
      ]),
    );
  });
  it('lets the traveller choose days, places and locks', () => {
    const [a, b] = [place('beach'), place('museum')];
    const free = timed(days[1]!, '09:00', '10:00', { selected_location_id: a.id });
    const train = timed(days[1]!, '11:00', '12:00', {
      selected_location_id: b.id,
      activity_type: 'TRANSPORT',
    });
    const { request } = plan(
      {
        dates: [days[1]],
        selected_location_ids: [b.id],
        locked_activity_ids: [free.id],
        day_start: '07:30',
        day_end: '22:00',
      },
      { places: [a, b], activities: [free, train] },
    );
    expect(request.days).toEqual([
      {
        date: days[1],
        window: { starts_at: at(days[1]!, '07:30'), ends_at: at(days[1]!, '22:00') },
      },
    ]);
    expect(request.pool).toEqual([{ selected_location_id: b.id, occurrence_key: 'auto:' + b.id }]);
    expect(request.fixed_day).toEqual([
      { activity_id: free.id, date: days[1], movable: false },
      { activity_id: train.id, date: days[1], movable: false },
    ]);
  });
  it('compares loose places with visiting them as listed', () => {
    const { request } = plan({}, { places: [place('beach')] });
    expect(request.baseline).toEqual({ kind: 'SAVED_ORDER' });
  });
});

describe('Requests that cannot become a plan', () => {
  const places = [place('beach')];
  it('explains each case with its own reason', () => {
    const over = Date.parse(at('2027-02-01', '08:00'));
    expect(() => plan({}, { places }, over)).toThrow(refusal('TRIP_OVER'));
    const lastEvening = Date.parse(at(days[2]!, '17:30'));
    expect(() => plan({}, { places }, lastEvening)).toThrow(refusal('NO_TIME_LEFT'));
    expect(() => plan({}, {})).toThrow(refusal('NOTHING_TO_SCHEDULE'));
    expect(() => plan({}, { places: [place('accommodation')] })).toThrow(
      refusal('NOTHING_TO_SCHEDULE'),
    );
    const lunch = timed(days[1]!, '12:00', '13:00');
    expect(() => plan({}, { activities: [lunch] })).toThrow(refusal('NOTHING_TO_SCHEDULE'));
  });
  it('refuses references outside the trip', () => {
    for (const [auto, reason] of [
      [{ dates: ['2027-01-18'] }, 'OUTSIDE_TRIP'],
      [{ selected_location_ids: [randomUUID()] }, 'INVALID_SELECTED_LOCATION'],
      [{ locked_activity_ids: [randomUUID()] }, 'INVALID_ACTIVITY_REFERENCE'],
      [{ base_location_id: randomUUID() }, 'INVALID_SELECTED_LOCATION'],
    ] as const)
      expect(() => plan(auto, { places })).toThrow(
        expect.objectContaining({ code: 'VALIDATION_FAILED', details: { reason } }),
      );
  });
  it('caps the visits of one request', () => {
    const many = Array.from({ length: 101 }, () => place('beach'));
    expect(() => plan({}, { places: many })).toThrow(
      expect.objectContaining({
        code: 'DSS_SCOPE_TOO_LARGE',
        details: { actual: 101, limit: 100, split_by: 'requested' },
      }),
    );
  });
});

describe('Activity type of a new visit', () => {
  it.each([
    ['Bãi biển Mỹ Khê', 'beach', 'BEACH'],
    ['Công viên nước Mikazuki', 'water_park', 'SWIMMING'],
    ['Chùa Linh Ứng', 'temple', 'TEMPLE'],
    ['Nhà thờ Chính tòa Đà Nẵng', 'historic', 'CHURCH'],
    ['Bảo tàng Điêu khắc Chăm', 'museum', 'SIGHTSEEING'],
    ['Bếp Trang', 'catering.restaurant', 'FOOD'],
    ['Quán Nhà Thờ', 'cafe', 'FOOD'],
    ['Điểm tự ghim', undefined, 'OTHER'],
  ])('%s (%s) becomes %s', (name, category, type) => {
    expect(activityTypeFor({ name, category })).toBe(type);
  });

  it.each([
    ['Ăn trưa (đã đặt bàn)', 'MEAL'],
    ['ăn tối cùng nhóm', 'MEAL'],
    ['Bữa sáng ở khách sạn', 'MEAL'],
    ['Dinner cruise', 'MEAL'],
    ['Mua đồ ăn tối', 'OTHER'],
    ['Chợ Hàn', 'OTHER'],
  ])('plans %s as %s', (title, type) => {
    expect(plannedType(title, 'OTHER')).toBe(type);
  });
});
