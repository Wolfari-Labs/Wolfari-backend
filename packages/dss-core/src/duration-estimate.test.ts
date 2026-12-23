import { expect, it } from 'vitest';
import { duration, estimateDuration } from './index';

it.each([
  ['nature_area', 'Vườn Quốc gia Cát Bà - TP Hải Phòng', 240],
  ['nature_area', 'Phong Nha-Ke Bang National Park', 240],
  ['nature_area', 'Đỉnh đèo Hải Vân', 30],
  ['nature_area', 'Mã Pí Lèng Pass', 30],
  ['nature_area', 'Hồ Hoàn Kiếm', 45],
  ['nature_area', 'West Lake (Hanoi)', 45],
  ['nature_area', 'Hố Giang Thơm - Núi Thành - Quảng Nam', 90],
  ['nature_area', 'Danh thắng Ngũ Hành Sơn', 120],
  ['nature_area', 'Đỉnh Lảo Thẩn - Lào Cai', 180],
  ['nature_area', 'Bán đảo Sơn Trà', 180],
  ['nature_area', 'Han River Bridge', 30],
  ['nature_area', 'Suối nước nóng Trạm Tấu - Yên Bái', 120],
  ['performance_venue', 'Quảng Trường Vĩnh Long', 30],
  ['performance_venue', 'Hanoi Opera House', 90],
  ['trailhead', 'Phố đi bộ Hồ Gươm', 60],
  ['cave', 'Hang Múa', 90],
  ['waterfall', 'Thác Dải Yếm', 60],
])('estimates %s "%s" at %i minutes', (category, name, minutes) => {
  expect(estimateDuration(category, name)).toBe(minutes);
});
it('refines by name only in mixed categories and never beats a known value', () => {
  expect(estimateDuration('museum', 'Bảo tàng Vườn quốc gia Cúc Phương')).toBe(90);
  expect(estimateDuration('accommodation', 'Đỉnh Homestay')).toBeNull();
  expect(duration({ taxonomy: 'nature_area', name: 'Hồ Tây', poiMinutes: 75 })).toEqual({
    minutes: 75,
    origin: 'POI_ESTIMATE',
  });
  expect(duration({ taxonomy: 'nature_area', name: 'Hồ Tây' })).toEqual({
    minutes: 45,
    origin: 'POLICY_ESTIMATE',
    policy: 'dss-duration-v2',
  });
});
