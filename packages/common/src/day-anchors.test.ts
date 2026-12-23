import { describe, expect, it } from 'vitest';
import { dayAnchors, savedPlaceCategory, type AnchorActivity } from './day-anchors';

const at = (day: number, time: string) => Date.parse(`2032-05-0${day}T${time}:00+07:00`);
const locations = [
  { id: 'my-khe', latitude: 16.0612, longitude: 108.2465, category: 'beach' },
  { id: 'hoi-an', latitude: 15.8801, longitude: 108.338, category: 'old_quarter' },
  { id: 'hue', latitude: 16.4637, longitude: 107.5909, category: 'accommodation' },
];
let position = 0;
const visit = (
  place: string | null,
  start: [number, string],
  end: [number, string] = start,
  type = 'OTHER',
): AnchorActivity => ({
  id: `${place ?? 'none'}@${start.join('-')}`,
  activity_type: type,
  selected_location_id: place,
  starts_at: at(...start),
  ends_at: at(...end),
  scheduled_date: null,
  position: position++,
});
const run = (activities: AnchorActivity[], places = locations, days = 3) =>
  dayAnchors({
    timezone: 'Asia/Ho_Chi_Minh',
    starts_at: at(1, '00:00'),
    ends_at: at(1 + days, '00:00'),
    activities,
    locations: places,
  });
const brief = (activities: AnchorActivity[], places = locations) =>
  run(activities, places).map((day) => [day.source, day.selected_location_id, day.missing_reason]);

describe('day anchors', () => {
  it('uses the first located stop of the day and names its source', () => {
    const [day] = run([
      visit(null, [1, '07:00']),
      visit('my-khe', [1, '09:00']),
      visit('hoi-an', [1, '15:00']),
    ]);
    expect(day).toEqual({
      plan_date: '2032-05-01',
      source: 'ACTIVITY',
      selected_location_id: 'my-khe',
      activity_id: 'my-khe@1-09:00',
      arrival_location_id: null,
      missing_reason: null,
    });
  });
  it('keeps a stop without a time where the traveller put it', () => {
    const untimed = (place: string, position: number) => ({
      ...visit(place, [1, '00:00']),
      starts_at: null,
      ends_at: null,
      scheduled_date: '2032-05-01',
      position,
    });
    const morning = { ...visit('hue', [1, '08:00']), position: 1 };
    expect(run([untimed('my-khe', 2), morning])[0]).toMatchObject({
      selected_location_id: 'hue',
      arrival_location_id: 'my-khe',
    });
    expect(run([untimed('my-khe', 0), morning])[0]).toMatchObject({
      selected_location_id: 'my-khe',
      arrival_location_id: 'hue',
    });
  });
  it('leaves a day that only says "Huế" empty instead of borrowing Đà Nẵng', () =>
    expect(brief([visit('my-khe', [1, '09:00']), visit(null, [2, '09:00'])])).toEqual([
      ['ACTIVITY', 'my-khe', null],
      [null, null, 'LOCATION_MISSING'],
      [null, null, 'NO_ACTIVITY'],
    ]));
  it('leaves an empty day between two provinces empty', () =>
    expect(brief([visit('my-khe', [1, '09:00']), visit('hue', [3, '09:00'])])[1]).toEqual([
      null,
      null,
      'NO_ACTIVITY',
    ]));
  it('uses lodging that covers a day, up to the checkout day', () =>
    expect(
      brief([
        visit('hue', [1, '14:00'], [3, '11:00'], 'OTHER'),
        visit(null, [2, '19:00'], [2, '20:00']),
      ]),
    ).toEqual([
      ['ACTIVITY', 'hue', null],
      ['STAY', 'hue', null],
      ['STAY', 'hue', null],
    ]));
  it('does not treat a late night out as lodging', () =>
    expect(brief([visit('my-khe', [1, '22:00'], [2, '01:00'])])[1]?.[0]).not.toBe('STAY'));
  it('adds the arrival on a day that ends in another area', () => {
    const [day] = run([visit('my-khe', [1, '09:00']), visit('hue', [1, '16:00'])]);
    expect(day).toMatchObject({ selected_location_id: 'my-khe', arrival_location_id: 'hue' });
  });
  it('uses the destination only when all recorded places are known and in one area', () => {
    const area = locations.slice(0, 2);
    expect(brief([], area)).toEqual(Array(3).fill(['DESTINATION', 'my-khe', null]));
    expect(brief([], locations)[0]?.[0]).toBeNull();
    expect(brief([], [])[0]).toEqual([null, null, 'NO_ACTIVITY']);
    const unknown = { id: 'x', latitude: null, longitude: null, category: null };
    expect(brief([], [...area, unknown])[0]?.[0]).toBeNull();
  });
  it('uses the calendar date of an untimed activity', () => {
    const untimed = {
      ...visit('hoi-an', [1, '00:00']),
      starts_at: null,
      ends_at: null,
      scheduled_date: '2032-05-02',
    };
    expect(brief([untimed], locations)[1]).toEqual(['ACTIVITY', 'hoi-an', null]);
  });
});

describe('saved place category', () => {
  it.each([
    [['beach'], 'beach'],
    [['catering', 'catering.restaurant'], 'restaurant'],
    [['entertainment', 'entertainment.museum'], 'museum'],
    [['accommodation.hotel'], 'accommodation'],
    [['beach', 'catering.restaurant'], null],
    [['other'], null],
    [['building.tourism'], null],
    [undefined, null],
  ])('reads %j as %s', (categories, expected) =>
    expect(savedPlaceCategory(categories)).toBe(expected),
  );
});
