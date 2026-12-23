import type { Hours } from './facts';

/**
 * Typical opening hours by name and category, for places without recorded hours. They are planning
 * defaults, calibrated on the OpenStreetMap hours matched to the catalogue, not facts about a place:
 * the engine prefers them but never rejects a visit because of them.
 */
export const HOURS_ESTIMATE_VERSION = 'dss-hours-estimate-v1';

const ALL_DAY = '00:00-24:00';
const DAYLIGHT = '07:30-17:00';
const byCategory: Readonly<Record<string, string>> = {
  museum: '08:00-17:00',
  gallery: '09:00-18:00',
  historic: '07:30-17:30',
  temple: '07:00-18:00',
  market: '06:00-18:00',
  zoo: '08:00-17:00',
  theme_park: '08:30-18:00',
  water_park: '08:30-17:30',
  craft_village: '08:00-17:30',
  attraction: '08:00-17:30',
  performance_venue: '09:00-22:00',
  cave: DAYLIGHT,
  waterfall: DAYLIGHT,
  nature_area: '06:00-18:00',
  trailhead: '06:00-17:00',
  viewpoint: '05:00-19:00',
  park: '05:00-22:00',
  playground: '08:00-21:00',
  beach: ALL_DAY,
  bridge: ALL_DAY,
  old_quarter: ALL_DAY,
  walking_street: ALL_DAY,
  food_street: '10:00-23:00',
  restaurant: '09:00-22:00',
  cafe: '07:00-22:00',
  bar_nightlife: '16:00-24:00',
  entertainment: '09:00-22:00',
  shopping: '08:00-21:30',
  wellness: '09:00-21:00',
  sports_recreation: '06:00-21:00',
  traveler_service: '08:00-18:00',
  accommodation: ALL_DAY,
  campground: ALL_DAY,
  transport_hub: ALL_DAY,
  other: '08:00-20:00',
};
const word = (pattern: string) => new RegExp(`(?<![\\p{L}\\p{N}])(?:${pattern})(?![\\p{L}\\p{N}])`, 'u');
/** First match wins. The optional third item limits the rule to these categories. */
const byName: readonly (readonly [RegExp, string, (readonly string[])?])[] = [
  [word('24\\s*/\\s*(?:7|24)|24h|24 giờ|24 hours?|atm|cấp cứu'), ALL_DAY],
  [word('chợ đêm|night market'), '17:30-23:00'],
  [word('chợ nổi|floating market'), '05:00-10:00'],
  [word('múa rối|water puppet'), '14:00-21:30', ['performance_venue']],
  [word('circle k|7[- ]eleven|ministop|family ?mart|bệnh viện|hospital'), ALL_DAY, ['shopping', 'traveler_service', 'wellness', 'other']],
  [word('ngân hàng|bank|vietcombank|agribank|bidv|vietinbank|techcombank'), 'Mo-Fr 08:00-16:30', ['traveler_service', 'other']],
  [word('bưu điện|bưu cục|post office'), 'Mo-Sa 07:30-18:00', ['traveler_service', 'other']],
  [word('ubnd|ủy ban nhân dân|uỷ ban nhân dân'), 'Mo-Fr 07:30-17:00', ['traveler_service', 'other']],
  [word('vincom|aeon|lotte mart|big c|go!|mega market|trung tâm thương mại|plaza|mall'), '09:30-22:00', ['shopping', 'entertainment', 'other']],
  [word('bách hóa xanh|bách hoá xanh|winmart\\+?|co\\.?op ?food'), '06:30-21:30', ['shopping', 'other']],
  [word('nhà thuốc|pharmacy|pharmacity|long châu|an khang'), '07:00-22:00', ['shopping', 'wellness', 'traveler_service']],
  [word('cgv|galaxy cinema|lotte cinema|bhd star|rạp phim|cinema'), '09:00-24:00', ['entertainment', 'performance_venue']],
  [word('karaoke'), '10:00-24:00', ['entertainment', 'bar_nightlife']],
  [word('phở|bún|bánh mì|cơm tấm|xôi|cháo|hủ tiếu|mì quảng|bánh cuốn'), '06:00-21:00', ['restaurant']],
  [word('bia hơi|quán nhậu|quán ốc|ốc'), '14:00-23:30', ['restaurant', 'bar_nightlife']],
  // Open ground keeps no hours, whatever the category says.
  [/^(?:hồ(?! chí minh)|phố|đường|cầu|quảng trường|công trường|tượng|vịnh|đảo|quần đảo|bán đảo|bãi|biển|làng|đèo|núi|đỉnh|đồi|bến|ga|cột cờ|cổng|sông|suối|cù lao|cánh đồng|đầm|mũi|thảo nguyên|đài tưởng niệm)(?!\p{L})/u, ALL_DAY, ['historic', 'attraction', 'performance_venue', 'gallery', 'nature_area', 'park', 'trailhead']],
  [word('bridge|lake|street|square|bay|beach|island|pass|river|statue|monument|old town|ancient town|phố cổ|phố đi bộ|vịnh hạ long'), ALL_DAY, ['historic', 'attraction', 'performance_venue', 'gallery', 'nature_area']],
  [/^(?:động|hang|thác)(?!\p{L})/u, DAYLIGHT, ['historic', 'attraction', 'nature_area', 'temple']],
];

const DAYS = ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'];
const minutes = (value: string) => Number(value.slice(0, 2)) * 60 + Number(value.slice(3));
/** Estimated hours, or null when the category is unknown and the name says nothing. */
export function estimateHours(name: string, category: string | null | undefined): Hours | null {
  const text = name.normalize('NFC').toLowerCase();
  const kind = category ?? '';
  const raw =
    byName.find(([pattern, , only]) => (!only || only.includes(kind)) && pattern.test(text))?.[1] ??
    (Object.hasOwn(byCategory, kind) ? byCategory[kind] : undefined);
  if (!raw) return null;
  const [times, days = 'Mo-Su'] = raw.split(' ').reverse();
  const [first, last] = days.split('-').map((day) => DAYS.indexOf(day) + 1);
  const [start, end] = times.split('-').map(minutes);
  return {
    raw,
    kind: 'ACCESS',
    timezone: 'Asia/Ho_Chi_Minh',
    parser_version: HOURS_ESTIMATE_VERSION,
    estimated: true,
    windows: DAYS.map((_, i) => i + 1)
      .filter((day) => day >= first && day <= last)
      .map((weekday) => ({ weekday, start_minute: start, end_minute: end })),
    exceptions: [],
  };
}
