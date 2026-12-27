// POI-PLANNING: place profiles of data/poi/curation/planning/<province>.csv (pure, no I/O). A profile
// is the team's own decision about a place, so it outranks the rules and the other decision files.
import { parseAccessHours } from '../dss-hours.mjs';
import { HARD_HOURS, weeklyWindows } from './hours.mjs';

export const PLANNING_HEADER = ['wolfari_key', 'catalogue_name', 'province_code', 'area', 'priority', 'duration_min', 'hours', 'preferred',
  'meals', 'indoor', 'latitude', 'longitude', 'ticket_vnd_min', 'ticket_vnd_max', 'same_as', 'tip', 'source', 'decided_by'];
/** Columns that a file may leave out. */
export const OPTIONAL_COLUMNS = ['season'];
const MEALS = ['BREAKFAST', 'LUNCH', 'DINNER', 'SNACK'];
const TIP_LENGTH = 90;
/** Beaches and piers lie a little outside the catalogue records of their province. */
const BOUNDS_MARGIN = 0.02;
const DAYS = ['', 'thứ Hai', 'thứ Ba', 'thứ Tư', 'thứ Năm', 'thứ Sáu', 'thứ Bảy', 'Chủ nhật'];
const list = (value) => value.split('|').map((item) => item.trim()).filter(Boolean);
const clock = (minute) => `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;
const golden = (row) => row.tier <= 3;

/** Every record the profile files name, main or duplicate. */
export const profiledKeys = (files) => [...new Set(files.flatMap(({ records }) => records.flatMap((record) => [record.wolfari_key.trim(), ...list(record.same_as ?? '')])))];

/** "05:00-07:30;Fr-Su 16:00-18:30" → minutes of a day, with weekdays only when they are limited. */
export function parsePreferred(text) {
  const times = [];
  for (const part of text.split(';').map((item) => item.trim()).filter(Boolean)) {
    const { weekly } = parseAccessHours(part);
    if (!weekly?.length) return null;
    for (const [span, days] of Map.groupBy(weekly, ({ opens, closes }) => `${opens}-${closes}`)) {
      const [start_minute, closes] = span.split('-').map(Number);
      const end_minute = closes || 1440;
      if (end_minute <= start_minute) return null;
      times.push({ start_minute, end_minute, ...(days.length === 7 ? {} : { weekdays: days.map(({ day }) => day).sort((a, b) => a - b) }) });
    }
  }
  return times;
}

/** "3-9" or "10-12;1-3" → good months in order, null for all year, undefined when it cannot be read. */
export function parseSeason(text) {
  if (!text.trim()) return null;
  const months = new Set();
  for (const part of text.split(';')) {
    const [, first, last = first] = /^\s*(\d{1,2})(?:-(\d{1,2}))?\s*$/.exec(part) ?? [];
    // Winter is written as two ranges, so that a swapped pair is caught.
    if (!(Number(first) >= 1 && Number(last) <= 12 && Number(first) <= Number(last))) return undefined;
    for (let month = Number(first); month <= Number(last); month++) months.add(month);
  }
  return months.size === 12 ? null : [...months].sort((a, b) => a - b);
}

function parseLine(record, row, province, bounds) {
  const problems = [];
  const value = Object.fromEntries([...PLANNING_HEADER, ...OPTIONAL_COLUMNS].map((name) => [name, (record[name] ?? '').trim()]));
  const need = (condition, message) => { if (!condition) problems.push(message); };
  const whole = (name, low, high) => {
    const number = /^\d+$/.test(value[name]) ? Number(value[name]) : NaN;
    need(number >= low && number <= high, `${name} phải là số nguyên từ ${low} đến ${high}`);
    return number;
  };
  need(row.name_vi === value.catalogue_name, `tên trong kho là "${row.name_vi}", không phải "${value.catalogue_name}"`);
  need(value.province_code === province, `province_code phải là ${province} như tên tệp`);
  need(row.province === value.province_code, `kho ghi tỉnh ${row.province}, không phải ${value.province_code}`);
  const parsed = value.hours ? parseAccessHours(value.hours) : null;
  need(!parsed || parsed.weekly?.length, `giờ mở cửa không đọc được "${value.hours}"`);
  const preferred = parsePreferred(value.preferred);
  need(preferred, `giờ đẹp không đọc được "${value.preferred}" (mỗi khoảng nằm trong một ngày)`);
  const season = parseSeason(value.season);
  need(season !== undefined, `season không đọc được "${value.season}" (tháng 1 đến 12, ví dụ 3-9 hoặc 10-12;1-3)`);
  const meals = list(value.meals);
  need(meals.every((meal) => MEALS.includes(meal)) && new Set(meals).size === meals.length, `meals chỉ gồm ${MEALS.join(', ')}`);
  need(['true', 'false', ''].includes(value.indoor), 'indoor phải là true, false hoặc trống');
  need((value.latitude === '') === (value.longitude === ''), 'tọa độ cần cả latitude và longitude');
  let pin = null;
  if (value.latitude && value.longitude) {
    pin = { latitude: Number(value.latitude), longitude: Number(value.longitude) };
    const box = bounds.get(province);
    need(box && pin.latitude >= box.south - BOUNDS_MARGIN && pin.latitude <= box.north + BOUNDS_MARGIN &&
      pin.longitude >= box.west - BOUNDS_MARGIN && pin.longitude <= box.east + BOUNDS_MARGIN, `tọa độ ${value.latitude}, ${value.longitude} nằm ngoài tỉnh ${province}`);
  }
  need((value.ticket_vnd_min === '') === (value.ticket_vnd_max === ''), 'giá vé cần cả mức thấp và mức cao');
  const ticket = value.ticket_vnd_min && value.ticket_vnd_max
    ? { min: whole('ticket_vnd_min', 0, 1e9), max: whole('ticket_vnd_max', 0, 1e9) } : null;
  need(!ticket || !(ticket.min > ticket.max), 'giá vé thấp nhất lớn hơn giá cao nhất');
  const tipLength = [...value.tip.normalize('NFC')].length;
  need(tipLength <= TIP_LENGTH, `tip dài ${tipLength} ký tự, tối đa ${TIP_LENGTH}`);
  need(value.area.length <= 80, 'area dài quá 80 ký tự');
  need(value.source && value.source.length <= 300, 'thiếu source hoặc source dài quá 300 ký tự');
  need(/^[a-z-]+:\d{4}-\d{2}-\d{2}$/.test(value.decided_by), 'decided_by phải có dạng team:YYYY-MM-DD');
  const profile = {
    key: value.wolfari_key, province_code: value.province_code, priority: whole('priority', 1, 5), area: value.area || null,
    duration_min: whole('duration_min', 5, 1440), hours: value.hours || null,
    windows: parsed?.weekly?.length ? weeklyWindows(parsed.weekly) : null, preferred: preferred ?? [], season: season ?? null, meals,
    indoor: value.indoor ? value.indoor === 'true' : null, pin, ticket_vnd_min: ticket?.min ?? null, ticket_vnd_max: ticket?.max ?? null,
    tip: value.tip || null, source: value.source, decided_by: value.decided_by, same_as: list(value.same_as),
  };
  return { profile, problems };
}

/**
 * Reads every profile. `files` holds { name, header, records } per province file, `byKey` the catalogue
 * records they name and `bounds` the extent of each province. All mistakes are reported at once.
 */
export function readProfiles(files, byKey, bounds) {
  const problems = [];
  const profiles = [];
  const owner = new Map();
  const claim = (key, where) => {
    if (owner.has(key)) problems.push(`${where}: ${key} đã xuất hiện ở ${owner.get(key)}`);
    else owner.set(key, where);
  };
  for (const { name, header, records } of files) {
    const province = /^(\d{2})\.csv$/.exec(name)?.[1];
    if (!province) { problems.push(`planning/${name}: tên tệp phải là <mã tỉnh>.csv`); continue; }
    const columns = header.filter((column) => !OPTIONAL_COLUMNS.includes(column));
    if (new Set(header).size !== header.length || columns.length !== PLANNING_HEADER.length || !PLANNING_HEADER.every((column) => columns.includes(column))) {
      problems.push(`planning/${name}: các cột phải là ${PLANNING_HEADER.join(',')}, có thể thêm ${OPTIONAL_COLUMNS.join(',')}`);
      continue;
    }
    for (const [index, record] of records.entries()) {
      const key = record.wolfari_key.trim();
      const where = `planning/${name} dòng ${index + 2} (${key})`;
      const row = byKey.get(key);
      claim(key, where);
      if (!row) { problems.push(`${where}: mã không có trong kho`); continue; }
      const { profile, problems: found } = parseLine(record, row, province, bounds);
      problems.push(...found.map((problem) => `${where}: ${problem}`));
      for (const other of profile.same_as) {
        claim(other, where);
        if (!byKey.has(other)) problems.push(`${where}: mã trùng ${other} không có trong kho`);
        else if (golden(byKey.get(other)) && !golden(row)) problems.push(`${where}: ${other} là điểm golden nên phải là mã chính`);
      }
      profiles.push({ ...profile, where });
    }
  }
  if (problems.length) throw new Error(`Hồ sơ địa điểm không đạt (${problems.length} lỗi):\n${problems.slice(0, 30).join('\n')}`);
  return profiles;
}

/**
 * Makes each profiled record speak for its place: the records of same_as, and of any entity they
 * already belong to, become SAME members of one entity whose canonical record is the profiled one.
 * A name reviewed for that entity stays, unless the profiled record is golden and has its own.
 */
export function mergeProfiledEntities(profiles, entities, members, byKey) {
  const mains = new Map(profiles.map((profile) => [profile.key, profile]));
  const groupOf = (key) => (members.get(key)?.relation === 'SAME' ? entities.get(members.get(key).entity_id) : undefined);
  for (const profile of profiles) {
    const main = byKey.get(profile.key);
    const others = [...new Set(profile.same_as.map(groupOf))].filter(Boolean);
    const own = groupOf(profile.key) ?? (golden(main) ? undefined : others[0]);
    if (!own && !profile.same_as.length) continue;
    const absorbed = others.filter((group) => group !== own);
    const entity = own ?? { entity_id: `place-${profile.key}`, name_vi: main.name_vi, name_en: main.name_en, aliases: [], same: [main] };
    entity.canonical_key = profile.key;
    entity.aliases = [...new Set([...entity.aliases, ...absorbed.flatMap((group) => [group.name_vi, ...group.aliases])])];
    entities.set(entity.entity_id, entity);
    const join = (key) => {
      const other = mains.get(key);
      if (other && other !== profile) throw new Error(`${profile.where}: cùng một địa điểm với ${other.where} theo members.csv; gộp hai dòng hoặc sửa members.csv.`);
      if (!entity.same.some((row) => row.key === key)) entity.same.push(byKey.get(key));
      if (groupOf(key) === entity) return;
      members.set(key, {
        entity_id: entity.entity_id, wolfari_key: key, relation: 'SAME', method: 'team_profile',
        evidence: { reason: 'Cùng một địa điểm theo hồ sơ của nhóm', facts: key === profile.key ? 'canonical' : 'same_as' },
        decided_by: profile.decided_by, decided_at: decidedAt(profile),
      });
    };
    for (const group of absorbed) {
      for (const member of members.values()) if (member.entity_id === group.entity_id && member.relation !== 'SAME') member.entity_id = entity.entity_id;
      for (const row of group.same) join(row.key);
      entities.delete(group.entity_id);
    }
    for (const key of [profile.key, ...entity.same.map((row) => row.key), ...profile.same_as]) join(key);
    profile.duplicates = entity.same.filter((row) => row !== main);
  }
}
const decidedAt = ({ decided_by }) => `${decided_by.slice(-10)}T00:00:00.000Z`;

/**
 * A profiled place is offered and its other records are not: they keep answering for trips that saved
 * them, at the place of the main record. Golden records are never left out, so they share its card.
 */
export function decideProfiles(profiles, decisions, byKey) {
  for (const profile of profiles) {
    const main = byKey.get(profile.key);
    const known = decisions.get(profile.key)?.evidence.location;
    const at = profile.pin
      ? { ...profile.pin, access: true, province_code: profile.province_code, address: known?.address ?? main.address, source: profile.source, decided_by: profile.decided_by }
      : known ?? { latitude: main.latitude, longitude: main.longitude, province_code: main.province, address: main.address, source: `pois:${profile.key}`, decided_by: profile.decided_by };
    for (const row of [main, ...(profile.duplicates ?? [])]) {
      const before = decisions.get(row.key);
      const moved = row.latitude !== at.latitude || row.longitude !== at.longitude;
      const offered = row === main || golden(row);
      decisions.set(row.key, {
        explore_status: offered ? 'ELIGIBLE' : 'EXCLUDED', role: 'DESTINATION',
        reasons: [row === main ? 'team_profile' : 'same_place_as_profile'], method: 'team_profile',
        evidence: {
          ...(row === main ? {} : { main_key: main.key }),
          ...(before ? { replaces_decision: `${before.explore_status} ${before.reasons[0]}` } : {}),
          ...(moved ? { location: { ...at, address: at.address ?? row.address, replaces: { latitude: row.latitude, longitude: row.longitude } } } : {}),
        },
        decided_by: profile.decided_by, decided_at: decidedAt(profile),
      });
    }
  }
}

/** Table rows: one per profiled place, and one per other record of it. */
export function planningRows(profiles) {
  const columns = ['province_code', 'priority', 'area', 'duration_min', 'hours', 'windows', 'preferred', 'season', 'meals', 'indoor',
    'ticket_vnd_min', 'ticket_vnd_max', 'tip', 'source', 'decided_by'];
  return profiles.flatMap((profile) => {
    const said = Object.fromEntries(columns.map((column) => [column, profile[column]]));
    return [{ wolfari_key: profile.key, main_key: null, ...said },
      ...(profile.duplicates ?? []).map((row) => ({ wolfari_key: row.key, main_key: profile.key, ...said }))];
  }).sort((a, b) => (a.wolfari_key < b.wolfari_key ? -1 : 1));
}

/** Best times that a visit could never use because the place is closed then. Estimated hours prove nothing. */
export function closedPreferredTimes(planning, hours) {
  const open = new Map(hours.filter((row) => HARD_HOURS.has(row.source)).map((row) => [row.wolfari_key, row]));
  return planning.filter((row) => row.main_key === null).flatMap(({ wolfari_key, preferred }) => {
    const known = open.get(wolfari_key);
    if (!known) return [];
    const periods = new Map();
    // Hours past midnight are stored as two touching windows on two days; a preferred time stays in one.
    for (const { weekday, start_minute, end_minute } of known.windows) (periods.get(weekday) ?? periods.set(weekday, []).get(weekday)).push([start_minute, end_minute]);
    const fits = (time, day) => (periods.get(day) ?? []).some(([from, to]) => time.start_minute >= from && time.end_minute <= to);
    return preferred.flatMap((time) => {
      // Without weekdays the time is meant for the days it fits, so one such day is enough.
      const closed = time.weekdays ? time.weekdays.find((day) => !fits(time, day))
        : [...periods.keys()].some((day) => fits(time, day)) ? undefined : [...periods.keys()][0];
      return closed === undefined ? [] : [`${wolfari_key}: giờ đẹp ${clock(time.start_minute)}-${clock(time.end_minute)} ngoài giờ mở cửa ${DAYS[closed]} (${known.hours}, nguồn ${known.source})`];
    });
  });
}
