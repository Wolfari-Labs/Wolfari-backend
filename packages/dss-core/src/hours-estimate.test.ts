import { expect, it } from 'vitest';
import { estimateHours } from './hours-estimate';

const raw = (name: string, category: string | null) => estimateHours(name, category)?.raw;
it('estimates typical hours from the name first and the category second', () => {
  expect(raw('Bảo tàng A', 'museum')).toBe('08:00-17:00');
  expect(raw('Chợ đêm A', 'market')).toBe('17:30-23:00');
  expect(raw('Chợ A', 'market')).toBe('06:00-18:00');
  expect(raw('Phở Thìn', 'restaurant')).toBe('06:00-21:00');
  expect(raw('Phố Hàng Mã', 'restaurant')).toBe('09:00-22:00');
  expect(raw('Cafe 24/7', 'cafe')).toBe('00:00-24:00');
  expect(raw('Nơi lạ', null)).toBeUndefined();
  expect(raw('Nơi lạ', 'constructor')).toBeUndefined();
});
it('keeps open ground open, but not a building named after it', () => {
  expect(raw('Hồ Hoàn Kiếm', 'historic')).toBe('00:00-24:00');
  expect(raw('Lăng Hồ Chí Minh', 'historic')).toBe('07:30-17:30');
  expect(raw('Hồ Chí Minh Museum', 'historic')).toBe('07:30-17:30');
  expect(raw('Động Thiên Cung', 'historic')).toBe('07:30-17:00');
});
it('says that the hours are an estimate and lists the open days', () => {
  const hours = estimateHours('Ngân hàng A', 'traveler_service');
  expect(hours).toMatchObject({ estimated: true, kind: 'ACCESS', exceptions: [] });
  expect(hours!.windows.map((w) => w.weekday)).toEqual([1, 2, 3, 4, 5]);
  expect(hours!.windows[0]).toMatchObject({ start_minute: 480, end_minute: 990 });
});
