import {
  POI_LANDMARK_CATEGORIES,
  POI_TYPE_WORDS,
  VN_PROVINCES,
  VN_PROVINCE_ALIASES,
} from '@wolfari/common';

/** Lowercase, strip Vietnamese diacritics (đ → d) and punctuation. */
export function foldName(value: string): string {
  return value
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/[đĐ]/g, 'd')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}
/** Words with their accents kept; same positions as foldName(value).split(' '). */
function accentedWords(value: string): string[] {
  return value.normalize('NFD').toLowerCase().split(/[^\p{L}\p{N}\p{M}]+/u).filter(Boolean);
}
/** Order-free spelling of one word, so that "Hoà" and "Hòa" are the same. */
const spelling = (word: string) => [...word].sort().join('');
const hasAccent = (word: string) => /[\p{M}đ]/u.test(word);
/** False only when both words carry accents and differ ("đêm" and "đệm"). */
function sameWord(a: string, b: string): boolean {
  return !hasAccent(a) || !hasAccent(b) || spelling(a) === spelling(b);
}

type Phrase<T> = { words: string[]; accented: string[]; value: T };
const phrase = <T>(text: string, value: T): Phrase<T> => ({
  words: foldName(text).split(' '),
  accented: accentedWords(text),
  value,
});
const longestFirst = <T>(items: Phrase<T>[]) => items.sort((a, b) => b.words.length - a.words.length);
/** `words` holds the phrase at `at`; a typed accent must agree with the phrase. */
function phraseAt<T>(words: readonly string[], accented: readonly string[], at: number, p: Phrase<T>) {
  if (at < 0 || at + p.words.length > words.length) return false;
  return p.words.every((w, i) => words[at + i] === w &&
    (!hasAccent(accented[at + i]!) || spelling(accented[at + i]!) === spelling(p.accented[i]!)));
}

const AREAS = longestFirst(
  Object.entries(VN_PROVINCES).flatMap(([code, name]) =>
    [name, ...VN_PROVINCE_ALIASES[code as keyof typeof VN_PROVINCES]].flatMap((alias) => [
      phrase(alias, code),
      phrase(`${alias} city`, code),
    ]),
  ),
);
/** Joined to the area they precede: "TP.HCM", "ở Đà Nẵng". */
const AREA_PREFIXES = longestFirst(
  ['thành phố', 'tp', 'tỉnh', 'thị xã', 'ở', 'tại'].map((text) => phrase(text, null)),
);
const COUNTRY = longestFirst(['Việt Nam', 'Vietnam', 'VN'].map((text) => phrase(text, null)));
const TYPES = longestFirst(
  POI_TYPE_WORDS.flatMap(([texts, codes]) => texts.map((text) => phrase(text, codes as readonly string[]))),
);
const LANDMARKS = new Set<string>(POI_LANDMARK_CATEGORIES);
/** Heads of worship names; as query words they also mean that such places are wanted. */
const WORSHIP = longestFirst(['chùa', 'đền', 'đình', 'miếu', 'miễu', 'nhà thờ', 'giáo xứ', 'giáo họ', 'thánh thất',
  'thánh đường', 'tịnh xá', 'tịnh thất', 'thiền viện', 'tu viện', 'tổ đình', 'đan viện', 'hội thánh', 'điện thờ',
  'điện mẫu', 'niệm phật đường', 'pagoda', 'temple', 'church', 'cathedral', 'monastery', 'mosque', 'parish',
].map((text) => phrase(text, null)));
const WORSHIP_TOPICS = [...WORSHIP, ...['phật', 'đức mẹ', 'cổ tự', 'linh từ', 'tâm linh'].map((text) => phrase(text, null))];

export type SearchArea = {
  /** Province codes the area can be in; empty for a named district or ward. */
  codes: string[];
  /** Folded area text to look for in the name or address ("quan 1", "hoi an"). */
  local: string[];
};
type Split = { end: number; area: SearchArea | null };
/** Administrative area at the end of a text, e.g. "… Quận 1, TP.HCM". `end` = words before it. */
function splitArea(words: readonly string[], accented: readonly string[]): Split {
  let end = words.length;
  const codes = new Set<string>();
  const local: string[] = [];
  for (let round = 0; round < 3; round++) {
    let at = end;
    const country = COUNTRY.find((p) => phraseAt(words, accented, end - p.words.length, p));
    if (country) at -= country.words.length;
    const province = AREAS.find((p) => at >= p.words.length &&
      phraseAt(words.slice(0, at), accented, at - p.words.length, p));
    let start = -1;
    // Unaccented "nguyen hue" is the emperor and his streets, not an area.
    if (province && words[at - province.words.length - 1] === 'nguyen') break;
    if (province) {
      start = at - province.words.length;
      codes.add(province.value);
      // A city or former province is narrower than today's province.
      const name = province.words.join(' ');
      if (province.words.length > 1 && name !== foldName(VN_PROVINCES[province.value as keyof typeof VN_PROVINCES]))
        local.push(name);
    } else {
      const unit = districtAt(words, accented, at);
      if (!unit) break;
      start = unit.start;
      local.push(unit.name);
      if (unit.code) codes.add(unit.code);
    }
    for (let p; (p = AREA_PREFIXES.find((x) => phraseAt(words, accented, start - x.words.length, x))); )
      start -= p.words.length;
    end = start;
  }
  return end === words.length ? { end, area: null } : { end, area: { codes: [...codes], local } };
}
/** "Quận 1" and "Q.1" exist only in Hồ Chí Minh City; other units must be typed with accents. */
function districtAt(words: readonly string[], accented: readonly string[], end: number) {
  const joined = /^q(\d{1,2})$/.exec(words[end - 1] ?? '');
  if (joined) return { start: end - 1, name: `quan ${joined[1]}`, code: '79' };
  if (/^\d{1,2}$/.test(words[end - 1] ?? '') && ['quan', 'q', 'district'].includes(words[end - 2] ?? '') &&
    sameWord(accented[end - 2]!, 'quận'.normalize('NFD')))
    return { start: end - 2, name: `quan ${Number(words[end - 1])}`, code: '79' };
  for (let length = 3; length >= 1; length--) {
    const at = end - length - 1;
    if (at >= 0 && UNITS.has(spelling(accented[at]!))) return { start: at, name: words.slice(at, end).join(' '), code: '' };
  }
  return null;
}
const UNITS = new Set(['quận', 'huyện', 'phường', 'xã'].map((unit) => spelling(unit.normalize('NFD'))));

/** Taxonomy codes named by a text: the leading type word wins, then the last, then any other. */
function typeOf(words: readonly string[], accented: readonly string[]) {
  const lead = TYPES.find((p) => phraseAt(words, accented, 0, p));
  if (lead) return { codes: lead.value, bare: lead.words.length === words.length };
  const tail = TYPES.find((p) => phraseAt(words, accented, words.length - p.words.length, p));
  if (tail) return { codes: tail.value, bare: false };
  const inside = TYPES.find((p) => p.words.length > 0 && !LANDMARKS.has(p.value[0]!) &&
    words.some((_, at) => phraseAt(words, accented, at, p)));
  return inside ? { codes: inside.value, bare: false } : null;
}

export type PlaceQuery = {
  /** Folded words of the whole query. */
  words: string[];
  accented: string[];
  /** Folded words without the administrative area at the end; same as `words` without one. */
  core: string[];
  area: SearchArea | null;
  /** A province typed on its own is a ranking hint, never a geographic filter. */
  preferredProvince?: string;
  /** Kind of place asked for ("Hồ …" → nature_area, …); null for a bare proper name. */
  types: readonly string[] | null;
  /** The core only names a kind of place ("bảo tàng", "chợ đêm"): no exact name to look for. */
  generic: boolean;
};
export function parsePlaceQuery(text: string): PlaceQuery {
  const words = foldName(text).split(' ').filter(Boolean);
  const accented = accentedWords(text);
  const { end, area } = splitArea(words, accented);
  // "Đà Nẵng" alone is a name, not an area of something else.
  const core = end > 0 ? words.slice(0, end) : words;
  const type = typeOf(core, accented.slice(0, core.length));
  const province = end === 0 && area?.codes.length === 1 && !area.local.length ? area.codes[0] : undefined;
  return {
    words, accented, core, area: end > 0 ? area : null,
    ...(province ? { preferredProvince: province } : {}),
    types: type?.codes ?? null, generic: type?.bare === true,
  };
}

/** The query says that it looks for a worship place ("chùa Bằng", "Tran Quoc pagoda"). */
export function asksForWorship({ words, accented }: PlaceQuery): boolean {
  return words.some((_, at) => WORSHIP_TOPICS.some((p) => phraseAt(words, accented, at, p)));
}
export function isWorshipPlace(category: string, name: string): boolean {
  if (category === 'temple') return true;
  const words = foldName(name).split(' ').filter(Boolean);
  return WORSHIP.some((p) => phraseAt(words, accentedWords(name), 0, p));
}

/** How a label answers a query, best first. */
export const NAME_MATCH = Object.freeze({
  EXACT: 0, // the whole query
  EXACT_IN_AREA: 1, // the query without its area, found in that area
  PHRASE: 2, // contains the whole query
  WORDS: 3, // contains every query word ("Sân bay quốc tế Đà Nẵng")
  AREA_PHRASE: 4, // contains the query without its area, in that area
  AREA_WORDS: 5,
  TYPING: 6, // the last word is only a prefix
  INSIDE_WORD: 7,
  ADDRESS: 8, // the name alone does not answer the query
  SIMILAR: 9, // fuzzy
} as const);
export type LabelMatch = { match: number; coverage: number; leads: boolean; accents: boolean };

/** Every part word appears in the label in the same order, with other words between them. */
function follows(words: readonly string[], part: readonly string[]) {
  let at = 0;
  for (const word of words) if (word === part[at]) at++;
  return at === part.length;
}
function contains(words: readonly string[], part: readonly string[]) {
  return ` ${words.join(' ')} `.includes(` ${part.join(' ')} `);
}
/**
 * Best match of one label. The label's own area ("Chợ Bến Thành - Quận 1 - TPHCM") is ignored when
 * it agrees with the province of the record, unless only a type word would be left.
 */
export function matchLabel(query: PlaceQuery, label: string, province: string | null, inArea: boolean): LabelMatch {
  const words = foldName(label).split(' ').filter(Boolean);
  const accented = accentedWords(label);
  const own = splitArea(words, accented);
  const strip = own.area && own.end > 0 && (!own.area.codes.length || own.area.codes.includes(province ?? '')) &&
    !typeOf(words.slice(0, own.end), accented.slice(0, own.end))?.bare;
  const short = strip ? words.slice(0, own.end) : words;
  const same = (part: readonly string[], whole: readonly string[]) =>
    part.length === whole.length && part.every((w, i) => w === whole[i]);
  const { core } = query, whole = query.words;
  const narrowed = core.length < whole.length;
  const text = ` ${words.join(' ')}`;
  let match: number = NAME_MATCH.ADDRESS;
  if (same(words, whole)) match = NAME_MATCH.EXACT;
  else if (inArea && (same(words, core) || same(short, core))) match = NAME_MATCH.EXACT_IN_AREA;
  else if (contains(words, whole)) match = NAME_MATCH.PHRASE;
  else if (follows(words, whole)) match = NAME_MATCH.WORDS;
  else if (narrowed && inArea && contains(words, core)) match = NAME_MATCH.AREA_PHRASE;
  else if (narrowed && inArea && follows(words, core)) match = NAME_MATCH.AREA_WORDS;
  else if (!narrowed && (text.includes(` ${core.join(' ')}`) || (core.length > 1 && follows(words, core.slice(0, -1)) &&
    words.some((w) => w.startsWith(core.at(-1)!) && !core.includes(w)))))
    match = NAME_MATCH.TYPING;
  else if (inArea && text.includes(core.join(' '))) match = NAME_MATCH.INSIDE_WORD;
  const asked = new Set(whole);
  const accentOf = new Map(words.map((w, i) => [w, accented[i] ?? w]));
  const accents = whole.every((w, i) => !accentOf.has(w) || sameWord(query.accented[i] ?? w, accentOf.get(w)!));
  // Loose words with other accents are other words ("Làng … Bắc" is not "Lăng Bác").
  if (!accents && (match === NAME_MATCH.WORDS || match === NAME_MATCH.AREA_WORDS)) match = NAME_MATCH.ADDRESS;
  return {
    match,
    coverage: short.length ? short.filter((w) => asked.has(w)).length / short.length : 0,
    leads: text.startsWith(` ${core.join(' ')}`),
    accents,
  };
}

/**
 * 2 = the kind asked for, 1 = a sight or transport hub, 0 = any other business. A shop filed as a
 * sight keeps the kind its own name states ("Cà Phê Dinh Độc Lập" filed as a park).
 */
export function categoryFit(kinds: readonly string[] | null, category: string, name: string): number {
  const words = foldName(name).split(' ').filter(Boolean);
  const said = TYPES.find((p) => phraseAt(words, accentedWords(name), 0, p));
  if (LANDMARKS.has(category) && said && !said.value.some((code) => LANDMARKS.has(code)) &&
    !kinds?.some((code) => said.value.includes(code)))
    return 0;
  if (kinds?.includes(category)) return 2;
  return LANDMARKS.has(category) ? 1 : 0;
}
