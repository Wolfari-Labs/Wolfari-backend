// Search aliases for photographs only. Keep the type attached to a complete proper name.
// No address matching, free translation, fuzzy spelling or change to the place catalogue.
import { fold } from './lib.mjs';

const nature = 'nature_area beach cave viewpoint park island mountain lake bay nature';
const worship = 'temple pagoda church';
const built = 'museum gallery park performance_venue monument landmark';
const transport = 'nature_area bridge park beach';
// Entries in each row are equivalent only within a single feature family. A longer phrase
// (e.g. national park) takes precedence over a shorter one (park).
const features = [
  [nature, 'Vườn quốc gia', 'National Park'],
  [nature, 'Bán đảo', 'Peninsula'],
  [nature, 'Đảo', 'Island'],
  [nature, 'Hòn', 'Islet'],
  [nature, 'Vịnh', 'Bay'],
  [nature, 'Bãi biển|Bãi tắm', 'Beach'],
  [nature, 'Hang|Động', 'Cave|Grotto'],
  [nature, 'Núi', 'Mountain'],
  [nature, 'Đỉnh', 'Peak'],
  [nature, 'Đèo', 'Pass'],
  [nature, 'Hồ', 'Lake'],
  [nature, 'Sông', 'River'],
  [nature + ' waterfall', 'Thác nước|Thác', 'Waterfall|Falls'],
  [transport, 'Ngọn hải đăng|Hải đăng', 'Lighthouse'],
  [transport, 'Cầu treo', 'Suspension Bridge'],
  [transport, 'Cầu', 'Bridge'],
  [transport, 'Bến phà', 'Ferry Terminal|Ferry Wharf'],
  [transport, 'Bến tàu', 'Pier|Wharf'],
  [transport, 'Cảng tàu khách quốc tế', 'International Passenger Port|International Cruise Port'],
  [transport, 'Cảng', 'Port|Harbour|Harbor'],
  [worship, 'Chùa', 'Pagoda|Buddhist Temple'],
  [worship, 'Đền thờ|Đền', 'Temple'],
  [worship, 'Miếu', 'Shrine'],
  [worship, 'Đình làng|Đình', 'Communal House'],
  [worship, 'Nhà thờ chính tòa|Nhà thờ chính toà', 'Cathedral'],
  [worship, 'Nhà thờ giáo xứ|Nhà thờ', 'Church'],
  [worship, 'Tu viện', 'Monastery'],
  [worship + ' museum', 'Lăng vua', 'Tomb of Emperor'],
  [worship + ' museum', 'Lăng', 'Tomb|Mausoleum'],
  [built + ' temple', 'Cung|Điện', 'Palace'],
  [built + ' temple', 'Tượng đài', 'Monument'],
  [built + ' temple', 'Tượng', 'Statue'],
  [built, 'Đài tưởng niệm', 'Memorial'],
  [
    built + ' temple',
    'Khu di tích lịch sử|Di tích lịch sử|Khu di tích|Di tích',
    'Historic Site|Historical Site',
  ],
  [built, 'Viện bảo tàng|Bảo tàng', 'Museum'],
  [built, 'Nhà hát lớn', 'Opera House'],
  [built, 'Nhà hát', 'Theatre|Theater'],
  [built, 'Quảng trường', 'Square'],
  [built + ' nature_area theme_park water_park', 'Công viên', 'Park'],
  [built + ' nature_area', 'Vườn hoa', 'Flower Garden'],
  ['market', 'Chợ đêm', 'Night Market'],
  ['market', 'Chợ', 'Market'],
  ['old_quarter old_town', 'Phố cổ', 'Old Quarter|Old Town'],
].map(([categories, vi, en]) => ({
  categories: new Set([...categories.split(' '), 'historic', 'attraction']),
  vi: vi.split('|'),
  en: en.split('|'),
}));

const byVi = new Map(),
  byEn = new Map();
for (const feature of features) {
  for (const term of feature.vi) byVi.set(fold(term), feature);
  for (const term of feature.en) byEn.set(fold(term), feature);
}

const regions = {
  '01': ['ha noi', 'hanoi'],
  22: ['quang ninh', 'ha long', 'halong', 'cam pha', 'co to', 'van don', 'mong cai'],
  31: ['hai phong', 'haiphong', 'hai duong', 'cat ba', 'do son'],
  46: ['hue', 'thua thien hue'],
  48: ['da nang', 'danang', 'hoi an', 'quang nam'],
  79: ['ho chi minh', 'ho chi minh city', 'tp hcm', 'sai gon', 'saigon', 'binh duong', 'vung tau'],
};
const compounds = [
  'Hạ Long',
  'Cát Bà',
  'Hải Phòng',
  'Đà Nẵng',
  'Hà Nội',
  'Hội An',
  'Sài Gòn',
  'Vũng Tàu',
];
const joined = new Map(
  compounds.flatMap((name) => {
    const compact = fold(name).replaceAll(' ', '');
    return [
      [compact, name],
      [fold(name), compact[0].toUpperCase() + compact.slice(1)],
    ];
  }),
);
const generic =
  /^(?:du lich|trung tam|thanh pho|sinh thai|vien bao tang|cay xanh|cong cong|van hoa|lich su|quoc gia|quoc te|quoc tu|phat giao|thien chua|thanh duong|viet nam|vietnam|central|national|international|buddhist|historic|old town|city center|municipal|fishing|cathedral|church|pagoda|temple|tourist|famous)$/;
const unrelated =
  /(?:^| )(?:cong ty|cong nghiep|cua hang|kinh doanh|phan phoi|cho thue|dich vu|nha hang|khach san|resort|hotel|villa|spa|luxury|coffee|cafe|company|booking|restaurant|apartment|chung cu|du an|khu do thi|can ho|nha dat|thi tran|thanh pho|thi xa|tp|duong pho|street|district|shopping|showroom|phong thuy|dien may|trung tam|du lich|quoc te|cau ca)(?= |$)/;
function proper(name) {
  const key = fold(name);
  if (/(?:^| )(?:phường|quận|huyện)(?= |$)/iu.test(name)) return false;
  if (!/^\p{L}+(?: \p{L}+){0,4}$/u.test(name) || generic.test(key) || unrelated.test(key))
    return false;
  return key.includes(' ')
    ? key.replaceAll(' ', '').length >= 4
    : key.length >= 6 || joined.has(key);
}

function typedName(text, poi) {
  let words = text.split(' ');
  if (words.length > 20) return;
  // Overture sometimes concatenates the accented and ASCII forms of exactly the same label.
  const half = words.length / 2;
  if (
    Number.isInteger(half) &&
    fold(words.slice(0, half).join(' ')) === fold(words.slice(half).join(' '))
  )
    words = words.slice(0, half);
  const keys = words.map(fold);
  for (let n = Math.min(words.length - 1, 6); n > 0; n--) {
    const prefix = keys.slice(0, n).join(' ');
    const vi = byVi.get(prefix);
    if (vi) {
      const raw = words.slice(0, n).join(' ').toLowerCase();
      // Accent folding must not turn Đông into Động, Đào into Đảo or Vĩnh into Vịnh.
      const plain =
        n > 1 ||
        ['chua', 'cau', 'den', 'nui'].includes(prefix) ||
        (prefix === 'dong' && poi.category === 'cave');
      if (!vi.vi.some((term) => term.toLowerCase() === raw) && !(plain && raw === prefix)) return;
      return { feature: vi, name: words.slice(n).join(' ') };
    }
    const suffix = byEn.get(keys.slice(-n).join(' '));
    if (suffix) return { feature: suffix, name: words.slice(0, -n).join(' ') };
    const en = byEn.get(prefix);
    if (en && (keys[n] === 'of' || ['pagoda', 'lake', 'tomb of emperor'].includes(prefix)))
      return { feature: en, name: words.slice(n + (keys[n] === 'of' ? 1 : 0)).join(' ') };
  }
}

// Keep the full input names for the normal scoring path. Only synthesize extra bilingual
// expressions with a recognized feature in the correct category and no ambiguous location suffix.
export function photoNames(poi) {
  const originals = [poi.name_vi, poi.name_en, ...(poi.aliases ?? [])]
    .filter((v) => typeof v === 'string' && v.trim())
    .map((v) => v.trim());
  const names = new Set(originals);
  if (poi.coord_pileup) return [...names];
  for (const label of originals) {
    const parts = label
      .normalize('NFC')
      .replace(/\s+/g, ' ')
      .split(/\s*[,/–—()-]\s*/)
      .filter(Boolean);
    const regionsHere = regions[poi.province_code] ?? [];
    if (!parts.length) continue;
    const typed = typedName(parts[0], poi);
    if (!typed || !typed.feature.categories.has(poi.category) || !proper(typed.name)) continue;
    // A city-wide label such as "Ha Long Park" also occurs inside unrelated branded park names.
    if (typed.feature.en.includes('Park') && regionsHere.includes(fold(typed.name))) continue;
    // A second label must name the same feature or be its known regional qualifier.
    if (
      parts.slice(1).some((part) => {
        if (regionsHere.includes(fold(part).replace(/^(?:tp|thanh pho|tinh) /, ''))) return false;
        const other = typedName(part, poi);
        return other?.feature !== typed.feature || fold(other.name) !== fold(typed.name);
      })
    )
      continue;
    if (typed.feature.vi.includes('Hồ') && /^(?:cau|boi|ca|chi minh)(?: |$)/.test(fold(typed.name)))
      continue;
    for (const base of [typed.name, joined.get(fold(typed.name))].filter(Boolean)) {
      for (const vi of typed.feature.vi) names.add(vi + ' ' + base);
      for (const en of typed.feature.en) {
        if (en !== 'Tomb of Emperor') names.add(base + ' ' + en);
        if (['Tomb', 'Mausoleum', 'Temple', 'Statue', 'Monument', 'Museum'].includes(en))
          names.add(en + ' of ' + base);
        if (['Pagoda', 'Lake', 'Tomb of Emperor', 'Port'].includes(en)) names.add(en + ' ' + base);
      }
    }
  }
  return [...names];
}

// A district suffix is useful for disambiguation in the catalogue. An adjacent named
// photograph may omit it. Only use the shortened expression with independent GPS evidence.
export function localPhotoNames(poi) {
  const names = new Set(photoNames(poi));
  if (poi.coord_pileup) return [...names];
  for (const value of [poi.name_vi, poi.name_en].filter(Boolean)) {
    const [first, ...tail] = value
      .normalize('NFC')
      .split(/\s*[,–—()]\s*|\s+-\s+/)
      .filter(Boolean);
    if (!first || !tail.length || tail.length > 4) continue;
    const type = typedName(first, poi);
    if (!type || !type.feature.categories.has(poi.category) || !proper(type.name)) continue;
    if (fold(first).split(' ').length < 3) continue;
    const qualifiers = tail.map(fold);
    const local = regions[poi.province_code] ?? [];
    if (
      !qualifiers.some(
        (q) =>
          local.includes(q.replace(/^(?:tp|thanh pho|tinh) /, '')) ||
          /^(?:quan|phuong|huyen|xa|thi tran|district|ward|q) /.test(q),
      )
    )
      continue;
    if (
      qualifiers.some((q) =>
        /\b(?:nha hang|hotel|khach san|shop|cafe|homestay|bai do xe|resort)\b/.test(q),
      )
    )
      continue;
    for (const name of photoNames({ ...poi, name_vi: first, name_en: null, aliases: [] }))
      names.add(name);
  }
  return [...names];
}
