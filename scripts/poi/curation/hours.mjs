// POI-HOURS: weekly opening hours from low-confidence sources (pure, no I/O).
import { parseAccessHours } from '../dss-hours.mjs';
import { distanceMeters } from './text.mjs';

export const HOURS_HEADER = ['wolfari_key', 'catalogue_name', 'hours', 'source', 'reference', 'collected_on'];
const DAYS = { mon: 'Mo', tue: 'Tu', wed: 'We', thu: 'Th', fri: 'Fr', sat: 'Sa', sun: 'Su' };

/**
 * Rewrites a loosely typed OSM value into the strict weekly form of dss-hours.mjs, or null.
 * Public holidays are dropped, dawn and dusk become 06:00 and 18:00, and an open end becomes 22:00:
 * the result is a planning aid, never proof that a place is open.
 */
export function simplifyHours(raw) {
  let text = String(raw ?? '').normalize('NFKC').replace(/["“”][^"“”]*["“”]/g, '').replace(/[–—−]/g, '-').trim();
  if (/^(24\s*\/\s*7|24h|open 24 hours?)$/i.test(text)) return 'Mo-Su 00:00-24:00';
  text = text
    .replace(/\b(mon|tue|wed|thu|fri|sat|sun)[a-z]*\b\.?/gi, (_, day) => DAYS[day.toLowerCase()])
    .replace(/\b(mo|tu|we|th|fr|sa|su)\b/gi, (day) => day[0].toUpperCase() + day[1].toLowerCase())
    .replace(/\bsunrise\b|\bdawn\b/gi, '06:00').replace(/\bsunset\b|\bdusk\b/gi, '18:00')
    .replace(/(\d{1,2})(?:[:.h](\d{2}))?\s*([ap])\.?m\.?/gi, (_, h, m, half) =>
      `${(Number(h) % 12) + (half.toLowerCase() === 'p' ? 12 : 0)}:${m ?? '00'}`)
    .replace(/\b(\d{1,2})[h.](\d{2})?(?!\d)/gi, (_, h, m) => `${h}:${m ?? '00'}`)
    .replace(/(^|[^\d:])(\d):(\d{2})/g, '$10$2:$3')
    .replace(/(\d{2}:\d{2})\+/g, '$1-22:00').replace(/-(\d{2}:\d{2})-22:00/g, '-$1')
    .replace(/\s*-\s*/g, '-').replace(/\s*,\s*/g, ',').replace(/,PH\b|\bPH,/g, '').replace(/\bMo-Su(?=\d)/g, 'Mo-Su ')
    .replace(/(Mo|Tu|We|Th|Fr|Sa|Su):?\s*(?=\d)/g, '$1 ')
    // "Mo-Fr 08:00-17:00, Sa 08:00-12:00" is a list of rules written with commas.
    .replace(/(\d{2}:\d{2}),(?=[MTWFS][a-z])/g, '$1;').replace(/\|\||\n/g, ';');
  const clauses = text.split(';').map((part) => part.trim()).filter((part) => part && !/\b(PH|SH|easter)\b/i.test(part));
  const strict = clauses.join('; ');
  const parsed = parseAccessHours(strict);
  if (parsed.status === 'SOURCE_SUPPORTED' && parsed.weekly.length) return strict;
  // Later rules replace earlier ones for their days ("Mo-Su 08:00-17:00; Mo off").
  const byDay = new Map();
  for (const clause of clauses) {
    const one = parseAccessHours(clause);
    if (one.status !== 'SOURCE_SUPPORTED') return null;
    const [, days, times] = /^((?:[MTWFS][a-z][-,]?)+)?\s*(.*)$/.exec(clause);
    const covered = parseAccessHours(`${days ?? 'Mo-Su'} 08:00-09:00`).weekly.map((w) => w.day);
    for (const day of covered) byDay.set(day, times);
  }
  return byDay.size ? weekly(byDay) : null;
}
const CODES = ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'];
function weekly(byDay) {
  const groups = new Map();
  for (let day = 1; day <= 7; day++) {
    const times = byDay.get(day);
    if (times && !/^(off|closed)$/.test(times)) groups.set(times, [...(groups.get(times) ?? []), CODES[day - 1]]);
  }
  return groups.size ? [...groups].map(([times, days]) => `${days.length === 7 ? 'Mo-Su' : days.join(',')} ${times}`).join('; ') : null;
}

/** Hours that cannot be right for the kind of place; everything merely doubtful is kept. */
export function implausible(hours, category) {
  const { weekly: week } = parseAccessHours(hours);
  const length = (w) => w.closes - w.opens + (w.end_day_offset ? 1440 : 0);
  const total = week.reduce((sum, w) => sum + length(w), 0);
  const night = week.every((w) => (w.opens >= 1260 || w.opens < 240) && length(w) < 720);
  if (['museum', 'gallery', 'zoo', 'historic'].includes(category) && total < 10000 && week.some((w) => w.end_day_offset || w.closes > 1350)) return 'đóng cửa quá khuya';
  if (total < 300) return 'dưới 5 giờ mỗi tuần';
  if (total >= 10000 && ['museum', 'gallery', 'zoo', 'theme_park', 'water_park', 'performance_venue', 'craft_village'].includes(category)) return 'mở suốt ngày đêm';
  if (night && !['performance_venue', 'bar_nightlife', 'entertainment', 'market', 'restaurant', 'food_street', 'walking_street', 'accommodation', 'cafe', 'transport_hub', 'traveler_service', 'other'].includes(category)) return 'chỉ mở ban đêm';
  return null;
}

const fold = (value) => value.normalize('NFD').replace(/\p{M}/gu, '').replace(/đ/gi, 'd').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
/** Sources from the most to the least reliable: the team's own decision, then records of the place itself. */
export const HOURS_SOURCES = ['team', 'website', 'openstreetmap', 'guide', 'knowledge'];
/** Hours a plan must respect; the other sources are only preferences. */
export const HARD_HOURS = new Set(['team', 'website', 'openstreetmap']);
/** Daily windows of parsed weekly hours; a period past midnight becomes two touching windows. */
export function weeklyWindows(week) {
  return week.flatMap(({ day, opens, closes, end_day_offset }) => (end_day_offset && closes > 0
    ? [{ weekday: day, start_minute: opens, end_minute: 1440 }, { weekday: (day % 7) + 1, start_minute: 0, end_minute: closes }]
    : [{ weekday: day, start_minute: opens, end_minute: end_day_offset ? 1440 : closes }]))
    .sort((a, b) => a.weekday - b.weekday || a.start_minute - b.start_minute);
}
/**
 * Release rows from hours.csv and the place profiles, which win. Every record of one place takes the
 * hours of its best-sourced record.
 */
export function hoursRows(list, members, planning = []) {
  const rows = new Map();
  const rank = (row) => HOURS_SOURCES.indexOf(row.source);
  for (const { wolfari_key, hours, source, reference, collected_on } of list) {
    const parsed = parseAccessHours(hours);
    if (!parsed.weekly?.length) throw new Error(`hours.csv: ${wolfari_key} có giờ không đọc được "${hours}".`);
    if (source === 'team' || !HOURS_SOURCES.includes(source) || !reference || !/^\d{4}-\d{2}-\d{2}$/.test(collected_on)) throw new Error(`hours.csv: ${wolfari_key} thiếu nguồn, tham chiếu hoặc ngày.`);
    if (rows.has(wolfari_key)) throw new Error(`hours.csv: ${wolfari_key} xuất hiện hai lần.`);
    rows.set(wolfari_key, { wolfari_key, hours, windows: weeklyWindows(parsed.weekly), source, reference, collected_on });
  }
  for (const { wolfari_key, main_key, hours, windows, source, decided_by } of planning)
    if (hours && main_key === null) rows.set(wolfari_key, { wolfari_key, hours, windows, source: 'team', reference: source, collected_on: decided_by.slice(-10) });
  const places = Map.groupBy(members.filter((member) => member.relation === 'SAME'), (member) => member.entity_id);
  for (const group of places.values()) {
    const best = group.map((member) => rows.get(member.wolfari_key)).filter(Boolean).sort((a, b) => rank(a) - rank(b) || (a.wolfari_key < b.wolfari_key ? -1 : 1))[0];
    if (best) for (const { wolfari_key } of group) rows.set(wolfari_key, { ...best, wolfari_key });
  }
  return [...rows.values()].sort((a, b) => (a.wolfari_key < b.wolfari_key ? -1 : 1));
}

/** Words that say what a place is or which city it is in, not which one. */
const KIND = new Set(('khach san hotel hostel homestay nha nghi villa resort apartment quan cafe ca phe coffee tra sua milk tea restaurant nha hang an com pho bun banh mi nem oc lau nuong bar pub grill bbq buffet bistro bakery kitchen house food foods ' +
  'indian italian japanese korean thai chinese vegan vegetarian chay halal cuisine pizza burger ngon hot the and new shop store cua hang sieu thi mart market cho gym fitness yoga spa massage salon barber barbershop ngan hang bank atm nha thuoc pharmacy benh vien phong kham truong ' +
  'bao tang museum chua pagoda temple den cong vien park du lich va cua viet nam vietnam ha noi hanoi sai gon saigon da nang danang hue hoi da lat dalat nha trang ho chi minh city tp chi nhanh co so trung tam so').split(' '));
const words = (name) => new Set(fold(name).split(' ').filter(Boolean));

/** Broad kind of a catalogue category; null when the category says nothing. */
const GROUPS = { food: ['restaurant', 'cafe', 'bar_nightlife', 'food_street'], stay: ['accommodation', 'campground'], shop: ['shopping'], market: ['market'],
  sight: ['museum', 'gallery', 'historic', 'temple', 'zoo', 'theme_park', 'water_park', 'park', 'attraction', 'beach', 'nature_area', 'cave', 'waterfall', 'bridge', 'craft_village', 'viewpoint', 'old_quarter', 'trailhead', 'performance_venue', 'playground'] };
const groupOf = (category) => Object.keys(GROUPS).find((name) => GROUPS[name].includes(category)) ?? null;
/** Broad kind of an OSM object from its tags. */
export function osmGroup({ amenity, tourism, historic, leisure, shop } = {}) {
  if (/^(restaurant|cafe|bar|pub|fast_food|food_court|ice_cream|biergarten|nightclub)$/.test(amenity ?? '')) return 'food';
  if (/^(hotel|hostel|motel|guest_house|apartment|chalet|camp_site|resort)$/.test(tourism ?? '')) return 'stay';
  if (amenity === 'marketplace') return 'market';
  if (tourism || historic || /^(park|garden|water_park|nature_reserve|stadium)$/.test(leisure ?? '') || /^(place_of_worship|theatre|arts_centre)$/.test(amenity ?? '')) return 'sight';
  if (shop) return 'shop';
  return amenity ? 'service' : null;
}
const NEAR = new Set(['food stay', 'market shop']);
function agree(a, b) {
  return a === b || NEAR.has([a, b].sort().join(' '));
}

/** Whether an OSM object and a catalogue record are one place, by name, kind and distance. */
export function matchScore(place, row) {
  const meters = distanceMeters({ latitude: Number(place.lat), longitude: Number(place.lon) }, row);
  if (meters > 250) return null;
  const [mine, theirs] = [groupOf(row.category), place.group ?? null];
  const known = mine && theirs;
  let score = 0;
  for (const a of place.names) for (const b of [row.name_vi, row.name_en, ...row.aliases]) {
    if (!a || !b) continue;
    const [x, y] = [words(a), words(b)];
    if (!x.size || !y.size) continue;
    // A sight never takes the hours of a cafe that carries its name, nor the reverse.
    if (known && !agree(mine, theirs)) continue;
    if (fold(a) === fold(b)) { score = 1; continue; }
    const own = (set) => [...set].filter((w) => !KIND.has(w) && w.length > 1);
    const [p, q] = [own(x), own(y)];
    if (!p.length || !q.length) continue;
    const shared = p.filter((w) => y.has(w));
    const whole = shared.length === p.length && shared.length === q.length;
    // One shared word is only enough for the same kind of place on the same spot.
    if (!whole && shared.length < 2 && !(known && meters <= 10 && (shared[0]?.length ?? 0) >= 4)) continue;
    score = Math.max(score, (2 * shared.length) / (p.length + q.length) * (shared.length === Math.min(p.length, q.length) ? 1 : 0.8) * 0.95);
  }
  const needed = meters <= 40 ? 0.6 : meters <= 120 ? 0.75 : 0.9;
  return score >= needed ? { score, meters } : null;
}

const LD_DAYS = { monday: 1, tuesday: 2, wednesday: 3, thursday: 4, friday: 5, saturday: 6, sunday: 7, mo: 1, tu: 2, we: 3, th: 4, fr: 5, sa: 6, su: 7 };
const clock = (value) => {
  const [, h, m] = /^(\d{1,2}):(\d{2})/.exec(String(value ?? '')) ?? [];
  return h === undefined ? null : `${h.padStart(2, '0')}:${m}`;
};
function linkedHours(node, depth = 0) {
  if (!node || typeof node !== 'object' || depth > 6) return null;
  if (Array.isArray(node)) {
    for (const item of node) {
      const hours = linkedHours(item, depth + 1);
      if (hours) return hours;
    }
    return null;
  }
  const spec = node.openingHoursSpecification;
  if (spec) {
    const byDay = new Map();
    for (const one of [spec].flat()) {
      if (one?.validFrom || one?.validThrough) continue;
      let [open, close] = [clock(one?.opens), clock(one?.closes)];
      if (!open || !close) continue;
      if (/^23:59/.test(close) || (open === '00:00' && close === '00:00')) close = '24:00';
      if (open === close) continue;
      const days = [one.dayOfWeek ?? Object.keys(LD_DAYS).slice(0, 7)].flat().map((day) => LD_DAYS[String(day?.['@id'] ?? day).replace(/^.*\//, '').toLowerCase()]).filter(Boolean);
      for (const day of days) byDay.set(day, byDay.has(day) && byDay.get(day) !== `${open}-${close}` ? `${byDay.get(day)},${open}-${close}` : `${open}-${close}`);
    }
    const hours = byDay.size ? weekly(byDay) : null;
    if (hours && parseAccessHours(hours).status === 'SOURCE_SUPPORTED') return hours;
  }
  if (node.openingHours) {
    const hours = simplifyHours([node.openingHours].flat().join('; '));
    if (hours) return hours;
  }
  for (const key of ['@graph', 'mainEntity', 'location', 'department', 'publisher', 'provider', 'about']) {
    const hours = linkedHours(node[key], depth + 1);
    if (hours) return hours;
  }
  return null;
}
const TIME = String.raw`(\d{1,2})\s*(?:[:.h]|giờ|g)?\s*(\d{2})?\s*(?:phút)?\s*(am|pm|a\.m\.?|p\.m\.?|sáng|trưa|chiều|tối|đêm)?`;
const LABEL = String.raw`(?:giờ|thời gian)\s*(?:mở\s*cửa|hoạt\s*động|phục\s*vụ|đón\s*khách|tham\s*quan|làm\s*việc)|mở\s*cửa|opening\s*(?:hours?|times?)|open(?:ing)?\s*(?:daily|hours?)|business\s*hours?|hours\s*of\s*operation`;
const RANGE = String.raw`(?:‹([A-Za-z,-]+)›[^\d<>‹]{0,12})?${TIME}\s*(?:-|–|—|~|đến|tới|to|until)\s*${TIME}(?!\s*[\d/])`;
const VISIBLE = new RegExp(String.raw`(?:${LABEL})[^\d<>‹]{0,60}?${RANGE}(?:[^\d<>‹]{0,20}${RANGE})?`, 'giu');
const VI_DAYS = { 2: 'Mo', hai: 'Mo', 3: 'Tu', ba: 'Tu', 4: 'We', tư: 'We', 5: 'Th', năm: 'Th', 6: 'Fr', sáu: 'Fr', 7: 'Sa', bảy: 'Sa', bẩy: 'Sa' };
/** "Thứ 2 - Chủ nhật" and "Monday to Friday" → ‹Mo-Su›, so that a day number is never read as an hour. */
const markDays = (text) => text
  .replace(/(?<![\p{L}\d])(?:thứ|t\.?)\s*([2-7]|hai|ba|tư|năm|sáu|bảy|bẩy)(?![\p{L}\d]|:\d)/giu, (_, day) => `‹${VI_DAYS[day.toLowerCase()]}›`)
  .replace(/(?<!\p{L})(?:chủ nhật|cn)(?!\p{L})/giu, '‹Su›')
  .replace(/(?<!\p{L})(mon|tue|wed|thu|fri|sat|sun)(?:s|nes|rs|ur)?(?:day)?s?(?!\p{L})/giu, (_, day) => `‹${DAYS[day.toLowerCase()]}›`)
  .replace(/‹(\w\w)›\s*(?:-|–|—|đến|tới|to|until)\s*(?:hết\s*)?‹(\w\w)›/giu, '‹$1-$2›')
  .replace(/‹([\w-]+)›\s*(?:,|&amp;|&|và|and)\s*‹([\w-]+)›/giu, '‹$1,$2›');
function spoken(h, m, half) {
  let hour = Number(h);
  const minute = Number(m ?? 0);
  if (/^(pm|p\.m|chiều|tối)/i.test(half ?? '') && hour < 12) hour += 12;
  if (/^(am|a\.m|sáng)/i.test(half ?? '') && hour === 12) hour = 0;
  if (/^đêm/i.test(half ?? '') && hour >= 6 && hour < 12) hour += 12;
  return hour > 24 || minute > 59 || (hour === 24 && minute) ? null : hour * 60 + minute;
}
const stamp = (n) => `${String(Math.floor(n / 60)).padStart(2, '0')}:${String(n % 60).padStart(2, '0')}`;
/** Weekly hours that a page states about itself: structured data first, then a labelled "8h00 - 22h00". */
export function pageHours(html) {
  for (const [, body] of html.matchAll(/<script[^>]*application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      const hours = linkedHours(JSON.parse(body.trim()));
      // Every day 09:00-17:00 is what SEO plugins publish when the owner never typed any hours.
      if (hours && hours.replace('Mo,Tu,We,Th,Fr,Sa,Su', 'Mo-Su') !== 'Mo-Su 09:00-17:00') return hours.replace('Mo,Tu,We,Th,Fr,Sa,Su', 'Mo-Su');
    } catch { /* broken structured data is ignored */ }
  }
  const text = html.replace(/<(script|style|noscript)\b[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;|&#160;/g, ' ').replace(/&ndash;|&#8211;|&mdash;|&#8212;/g, '-').replace(/\s+/g, ' ').normalize('NFC');
  const byDay = new Map();
  for (const match of markDays(text).matchAll(VISIBLE)) {
    const [whole] = match;
    // "8 - 22" without any clock mark is as likely a date or a price.
    if (!/\d\s*(?:[:.h]\s*\d{2}|h\b|g\b|giờ|am|pm|a\.m|p\.m)/i.test(whole)) continue;
    let previous = null;
    for (const [days, h1, m1, half1, h2, m2, half2] of [match.slice(1, 8), match.slice(8, 15)]) {
      if (h1 === undefined) continue;
      const from = spoken(h1, m1, half1);
      let to = spoken(h2, m2, half2);
      if (from === null || to === null || from === 1440) continue;
      if (to === 0) to = 1440;
      // "8:00 - 5:00" means five in the afternoon.
      if (to <= from && to < 720 && to + 720 > from && !half2 && to >= 180) to += 720;
      if (to === from) continue;
      const times = `${stamp(from)}-${stamp(to)}`;
      if (previous && !days) {
        // "8:00 - 11:30, 13:30 - 17:00": the same days, after a lunch break.
        if (times === previous.times) continue;
        if (from <= previous.to) return null;
        for (const day of previous.days) byDay.set(day, `${previous.times},${times}`);
        continue;
      }
      const covered = parseAccessHours(`${days ?? 'Mo-Su'} 08:00-09:00`).weekly;
      if (!covered) continue;
      previous = { days: covered.map((w) => w.day), times, to };
      for (const { day } of covered) {
        // Pages that state several hours for one day are about several things.
        if (byDay.has(day) && byDay.get(day).split(',')[0] !== times) return null;
        byDay.set(day, times);
      }
    }
  }
  if (!byDay.size) return new RegExp(String.raw`(?:${LABEL})[^\d<>]{0,30}24\s*/\s*(?:7|24)(?!\d)`, 'iu').test(text) ? 'Mo-Su 00:00-24:00' : null;
  const hours = weekly(byDay);
  return hours && parseAccessHours(hours).status === 'SOURCE_SUPPORTED' ? hours : null;
}

/** Whether a page is about the place itself, not a tour seller or an umbrella brand: its title or host carries the name. */
export function pageIsAbout(html, host, name) {
  const heads = [...html.matchAll(/<title[^>]*>([\s\S]*?)<\/title>|<h1[^>]*>([\s\S]*?)<\/h1>|og:(?:site_name|title)"[^>]*content="([^"]*)"/gi)].map((m) => (m[1] ?? m[2] ?? m[3]).replace(/<[^>]+>/g, ' '));
  const text = ` ${fold(heads.join(' ').replace(/&amp;/g, '&'))} `;
  const site = fold(host.replace(/^www\./, '')).replace(/ /g, '');
  const own = [...words(name)].filter((w) => !KIND.has(w) && w.length > 1);
  const list = own.length ? own : [...words(name)].filter((w) => w.length > 1);
  const hits = list.filter((w) => text.includes(` ${w} `) || (w.length > 2 && site.includes(w))).length;
  return hits > 0 && hits / list.length >= 0.6;
}

/** Whether hours read from a web page fit a name that already says when the place opens. */
export function saneWebsiteRow({ catalogue_name, hours }) {
  const { weekly: week } = parseAccessHours(hours);
  if (!week?.length) return false;
  // Fewer than five days, or under 20 hours a week, is usually a line read out of its table.
  if (new Set(week.map((w) => w.day)).size < 5 || week.reduce((sum, w) => sum + w.closes - w.opens + (w.end_day_offset ? 1440 : 0), 0) < 1200) return false;
  const closes = Math.max(...week.map((w) => w.closes + (w.end_day_offset ? 1440 : 0)));
  const opens = Math.min(...week.map((w) => w.opens));
  if (/(?<!\p{L})(?:đêm|night)(?!\p{L})/iu.test(catalogue_name)) return closes >= 1260;
  if (/(?<!\p{L})(?:bảo tàng|museum)(?!\p{L})/iu.test(catalogue_name) && closes > 1350) return false;
  return closes >= 600 && (opens > 0 || closes === 1440);
}
