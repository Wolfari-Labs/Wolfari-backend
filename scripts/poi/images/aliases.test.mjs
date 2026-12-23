import assert from 'node:assert/strict';
import test from 'node:test';
import { photoNames } from './aliases.mjs';
import { fold, scoreCandidate } from './lib.mjs';

const labels = (name_vi, category, province_code) =>
  photoNames({ name_vi, category, province_code }).map(fold);

test('northern coast retains the feature and the complete proper name in both directions', () => {
  for (const [name, category, province, expected] of [
    ['Vịnh Hạ Long, Quảng Ninh', 'nature_area', '22', 'Halong Bay'],
    ['Ha Long Bay', 'historic', '22', 'Vịnh Hạ Long'],
    ['Hang Sửng Sốt', 'cave', '22', 'Sung Sot Cave'],
    ['Động Thiên Cung-Hạ Long', 'cave', '22', 'Thien Cung Grotto'],
    ['Bãi tắm Bãi Cháy', 'beach', '22', 'Bai Chay Beach'],
    ['Cầu Bãi Cháy', 'bridge', '22', 'Bai Chay Bridge'],
    ['Đảo Tuần Châu', 'nature_area', '22', 'Tuan Chau Island'],
    ['Hòn Trống Mái', 'nature_area', '22', 'Trong Mai Islet'],
    ['Bến tàu Cái Rồng', 'nature_area', '22', 'Cai Rong Pier'],
    ['Bến phà Bãi Cháy', 'nature_area', '22', 'Bai Chay Ferry Terminal'],
    ['Trung Trang Cave', 'cave', '31', 'Động Trung Trang'],
    ['Đảo Cát Bà', 'nature_area', '31', 'Cat Ba Island'],
    ['Vườn Quốc gia Cát Bà / Cat Ba National Park', 'nature_area', '31', 'Cat Ba National Park'],
    ['Hồ An Biên', 'nature_area', '31', 'An Bien Lake'],
    ['Cảng Hải Phòng', 'nature_area', '31', 'Hai Phong Port'],
    ['Haiphong Opera House', 'performance_venue', '31', 'Nhà hát lớn Hải Phòng'],
    ['Lê Chân Statue', 'historic', '31', 'Tượng Lê Chân'],
  ]) {
    assert.ok(labels(name, category, province).includes(fold(expected)), name);
  }
});

test('Vietnamese and English search aliases remain separate from POI identity', () => {
  for (const [name, category, province, expected] of [
    ['Chùa Thiên Mụ - TP Huế', 'temple', '46', 'Thien Mu Pagoda'],
    ['Cung Diên Thọ', 'historic', '46', 'Dien Tho Palace'],
    ['Động Huyền Không', 'cave', '48', 'Huyen Khong Cave'],
    ['Phố cổ Hội An, Đà Nẵng', 'old_quarter', '48', 'Hoi An Old Town'],
    ['Chùa Pháp Lâm Chua Phap Lam', 'temple', '48', 'Phap Lam Pagoda'],
    ['Khu di tích lịch sử Hỏa Lò', 'historic', '01', 'Hoa Lo Historic Site'],
    ['Temple of Ngoc Son', 'temple', '01', 'Đền Ngọc Sơn'],
    ['Hanoi Museum', 'museum', '01', 'Bảo tàng Hà Nội'],
    ['Cầu Calmette', 'bridge', '79', 'Calmette Bridge'],
    ['Nhà thờ Tân Định', 'temple', '79', 'Tan Dinh Church'],
  ])
    assert.ok(labels(name, category, province).includes(fold(expected)), name);
  const poi = Object.freeze({
    name_vi: 'Đền Ngọc Sơn',
    name_en: 'Ngoc Son Temple',
    aliases: Object.freeze(['Đền Ngọc Sơn', 'Other original name']),
    category: 'temple',
  });
  const names = photoNames(poi);
  assert.equal(names.filter((s) => s === poi.name_vi).length, 1);
  assert.ok(names.includes(poi.name_en) && names.includes('Other original name'));
  assert.ok(!names.map(fold).includes('ngoc son'));
});

test('do not translate unrelated categories, bare names, ambiguous descriptors or commercial strings', () => {
  for (const [name, category] of [
    ['Bãi Cháy', 'beach'],
    ['Hạ Long', 'nature_area'],
    ['Cầu Đen', 'bridge'],
    ['Công viên Trung Tâm', 'park'],
    ['Chùa Phật Giáo', 'temple'],
    ['Chùa Thiên Mụ - Nhà hàng', 'temple'],
    ['Chùa Thiên Mụ - Hải Phòng', 'temple'],
    ['Bãi biển Luxury Resort', 'beach'],
    ['Hồ Câu Cỏ Dại', 'nature_area'],
    ['Đào Nguyên', 'nature_area'],
    ['Vĩnh Ninh Thôn', 'historic'],
    ['Hàng Hành', 'historic'],
    ['Đông Dương Art', 'cave'],
    ['Ho Chi Minh City', 'nature_area'],
    ['Bai Chay Beach Hotel', 'beach'],
    ['Cat Ba Island', 'market'],
    ['Cầu Vân Đồn - Cầu Bãi Cháy', 'bridge'],
    ['Bến tàu 123', 'nature_area'],
  ])
    assert.deepEqual(labels(name, category, '46'), [fold(name)], name);
  const pileup = { name_vi: 'Cầu Calmette', category: 'bridge', coord_pileup: true };
  assert.deepEqual(photoNames(pileup), [pileup.name_vi]);
  assert.deepEqual(photoNames({}), []);
});

test('geo scoring improves for the translated subject and stays closed to a nearby different feature', () => {
  const poi = { name_vi: 'Cầu Bãi Cháy', category: 'bridge', province_code: '22' };
  const enriched = { ...poi, aliases: photoNames(poi) };
  const evidence = { kind: 'geo', distance: 35 };
  const photo = {
    title: 'File:Bai Chay Bridge.jpg',
    width: 3200,
    height: 2000,
    mime: 'image/jpeg',
  };
  assert.equal(scoreCandidate(poi, photo, evidence).heroEligible, false);
  assert.equal(scoreCandidate(enriched, photo, evidence).heroEligible, true);
  assert.equal(
    scoreCandidate(enriched, { ...photo, title: 'File:Bai Chay Beach.jpg' }, evidence).heroEligible,
    false,
  );
});
