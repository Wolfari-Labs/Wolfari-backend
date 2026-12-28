import { describe, expect, it } from 'vitest';
import { NAME_MATCH, categoryFit, foldName, matchLabel, parsePlaceQuery } from './poi-query';

const match = (query: string, label: string, province: string | null = null) => {
  const q = parsePlaceQuery(query);
  const inArea = !q.area || !q.area.codes.length || q.area.codes.includes(province ?? '');
  return matchLabel(q, label, province, inArea).match;
};

describe('place query', () => {
  it('folds accents, dashes, punctuation and spaces to the same words', () => {
    for (const text of ['Hồ Hoàn Kiếm', 'ho  hoan-kiem', 'HỒ HOÀN KIẾM!', 'Hồ Hoàn Kiếm'.normalize('NFD')])
      expect(foldName(text)).toBe('ho hoan kiem');
  });
  it.each([
    ['Hồ Gươm, Hà Nội', 'ho guom', ['01'], []],
    ['Chợ Bến Thành Quận 1', 'cho ben thanh', ['79'], ['quan 1']],
    ['cho ben thanh q.1 tphcm', 'cho ben thanh', ['79'], ['quan 1']],
    ['Chùa Cầu ở Hội An', 'chua cau', ['48'], ['hoi an']],
  ])('reads the area at the end of %s', (text, core, codes, local) => {
    const q = parsePlaceQuery(text);
    expect(q.core.join(' ')).toBe(core);
    expect([...q.area!.codes].sort()).toEqual(codes);
    expect(q.area!.local).toEqual(expect.arrayContaining(local));
  });
  it.each(['Đà Nẵng', 'nguyen hue', 'Cầu Rồng'])('finds no area to remove from %s', (text) =>
    expect(parsePlaceQuery(text)).toMatchObject({ area: null, core: foldName(text).split(' ') }));
  it.each(['Huệ', 'Nguyễn Huệ', 'nguyen hue', 'Đại Nội Huế'])('does not treat %s as a stand-alone province', (text) =>
    expect(parsePlaceQuery(text).preferredProvince).toBeUndefined());
  it('knows a kind of place without a proper name', () => {
    expect(parsePlaceQuery('sân bay Đà Nẵng')).toMatchObject({ generic: true });
    expect(parsePlaceQuery('Hồ Tây')).toMatchObject({ generic: false });
    expect(parsePlaceQuery('Hồ Tây').types).toContain('nature_area');
  });
});

describe('name match', () => {
  it('ranks the whole name over the name in its area, a longer name and other words', () => {
    expect(match('chợ bến thành', 'Chợ Bến Thành')).toBe(NAME_MATCH.EXACT);
    expect(match('Chợ Bến Thành Quận 1', 'Chợ Bến Thành', '79')).toBe(NAME_MATCH.EXACT_IN_AREA);
    expect(match('chợ bến thành', 'Khách sạn Chợ Bến Thành')).toBe(NAME_MATCH.PHRASE);
    expect(match('sân bay đà nẵng', 'Sân bay quốc tế Đà Nẵng', '48')).toBe(NAME_MATCH.WORDS);
    expect(match('chợ bến thà', 'Chợ Bến Thành')).toBe(NAME_MATCH.TYPING);
  });
  it('does not accept the same name outside the area asked for', () =>
    expect(match('Chợ Bến Thành Quận 1', 'Chợ Bến Thành', '01')).toBe(NAME_MATCH.ADDRESS));
  it('keeps differently accented words apart when both are accented', () => {
    const q = parsePlaceQuery('Chợ Đêm');
    expect(matchLabel(q, 'Chợ Đêm', null, true).accents).toBe(true);
    expect(matchLabel(q, 'Chợ Đệm', null, true).accents).toBe(false);
  });
  it('treats a shop filed as a sight as the shop its name states', () => {
    expect(categoryFit(null, 'park', 'Công viên 23 Tháng 9')).toBe(1);
    expect(categoryFit(null, 'park', 'Cà Phê Dinh Độc Lập')).toBe(0);
    expect(categoryFit(['nature_area'], 'nature_area', 'Hồ Tây')).toBe(2);
  });
});
