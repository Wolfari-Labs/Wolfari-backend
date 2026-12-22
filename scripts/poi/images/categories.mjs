#!/usr/bin/env node
// Region-specific Commons categories supplement the geotagged and Wikidata sources.
// A filename is a candidate only. The caller must still verify its metadata and licence.
import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { COMMONS_API, createHttp, mediawiki } from './http.mjs';
import { fold, lower } from './lib.mjs';

const PLACES = {
  Hanoi: '01',
  'Hạ Long': '22',
  Haiphong: '31',
  Huế: '46',
  'Da Nang': '48',
  'Hoi An': '48',
  'Ho Chi Minh City': '79',
};
// Deliberately bounded. These are actual Commons parent titles verified via categoryinfo.
const PARENTS = {
  Hanoi: [
    'Pagodas',
    'Temples',
    'Bridges',
    'Museums',
    'Parks',
    'Markets',
    'Monuments and memorials',
    'Communal houses',
    'Churches',
    'Buddhist temples',
    'Religious buildings',
  ],
  'Hạ Long': ['Parks'],
  Haiphong: ['Bridges'],
  Huế: ['Pagodas', 'Bridges', 'Museums', 'Markets'],
  'Da Nang': ['Bridges', 'Pagodas', 'Religious buildings', 'Museums', 'Temples'],
  'Hoi An': [
    'Religious buildings',
    'Temples',
    'Pagodas',
    'Museums',
    'Bridges',
    'Markets',
    'Monuments and memorials',
  ],
  'Ho Chi Minh City': [
    'Bridges',
    'Pagodas',
    'Communal houses',
    'Parks',
    'Temples',
    'Museums',
    'Markets',
    'Churches',
    'Buddhist temples',
    'Religious buildings',
    'Monuments and memorials',
  ],
};
const ROOTS = Object.entries(PARENTS).flatMap(([place, kinds]) =>
  kinds.map((kind) => 'Category:' + kind + ' in ' + place),
);
const TYPES = [
  ['chua', 'pagoda'],
  ['den', 'temple'],
  ['mieu', 'shrine'],
  ['dinh', 'communal house'],
  ['nha tho', 'church'],
  ['bao tang', 'museum'],
  ['cau', 'bridge'],
  ['cong vien', 'park'],
  ['cho', 'market'],
  ['bai bien', 'beach'],
  ['ho', 'lake'],
];
const ALIASES = {
  '01': ['ha noi', 'hanoi'],
  22: ['ha long', 'quang ninh'],
  31: ['hai phong', 'haiphong'],
  46: ['hue'],
  48: ['da nang', 'hoi an'],
  79: ['ho chi minh city', 'tp hcm', 'tphcm'],
};
const EXCLUDE =
  /^(?:di bo|vuot|duong bo|van hoa|tre em|trung tam|chinh toa|giao xu|dai liet si|lang|thanh pho|dau moi|sinh thai|quoc gia|den|chua|nha tho|nghia trang|cong vien|\d+)$/;

function identity(value, code) {
  let full = lower(value);
  for (const area of ALIASES[code]) {
    if (fold(full).endsWith(' ' + area))
      full = full.split(' ').slice(0, -area.split(' ').length).join(' ');
  }
  const text = fold(full);
  for (const [type, english] of TYPES) {
    let words = full.split(' ');
    if (text.startsWith(type + ' ')) {
      words = words.slice(type.split(' ').length);
      if (
        (type === 'dinh' && fold(words[0]) === 'than') ||
        (type === 'den' && fold(words[0]) === 'tho')
      )
        words.shift();
    } else if (text.endsWith(' ' + english)) {
      words = words.slice(0, -english.split(' ').length);
    } else if (text.startsWith(english + ' of ')) {
      words = words.slice(english.split(' ').length + 1);
    } else continue;
    const proper = words.join(' ');
    const name = fold(proper);
    if (name.length < 4 || EXCLUDE.test(name)) return;
    return { id: code + ':' + type + ':' + name, proper, type, english };
  }
}

function indexPois(pois) {
  const index = new Map();
  for (const p of pois) {
    if (!Object.hasOwn(ALIASES, p.province_code)) continue;
    for (const label of [p.name_vi, p.name_en, ...(p.aliases ?? [])]) {
      if (!label) continue;
      const stem = label.split(/[,(_–—]|\s-\s/)[0];
      for (const name of new Set([label, stem])) {
        const key = identity(name, p.province_code);
        if (!key) continue;
        if (!index.has(key.id)) index.set(key.id, new Map());
        index.get(key.id).set(p.key, key.proper);
      }
    }
  }
  return index;
}

// Pick the view of a site ahead of portable objects, plaques, plants or crowds.
function suitability(title) {
  const text = fold(title);
  if (
    !/\.(?:jpe?g|webp|tiff?|png)$/i.test(title) ||
    /\b(?:statue|portrait|altar|inscription|painting|sign|map|plan|flag|logo|stamp|postcard|diagram|plaque|mosaic|timbers|coin|poster|colonnade|detail|infantry|battalion|soldiers?|battle|interior|artifacts?|radar|zpu|gun|fighters?|at (?:the )?museum|tennis court|corgwns|butterfl(?:y|ies)|insects?|flowers?)\b/.test(
      text,
    ) ||
    /\b(?:bang ky niem|cong nuoc|bien cam|mieng cong|mieu ngu hanh|mieu ong ta|thap phu do|tang [1-9]|ban cong|phap truong|bang ten|su tu|dang xay dung|the ky 19|19[0-7]\d|destroyed|hand cart)\b/.test(
      text,
    ) ||
    /\b(?:chan dung|tuong|ban tho|do tho|phien da|bia da|lu huong|cot co|phu dieu|tranh|la cay|chau hoa|den long|chum|chuong|thap huong|cau thang|chi tiet|thu phap|noi that|gian tho|cai cua|hoa van|bang hieu|so do|ban do|hoanh phi|hoa tiet|ho phap|cot tru|trong chanh dien|trong chinh dien|ben trong|co nhi vien|hang rao|lan can|cay kieng|khau hieu|loi day|chan den|buc giang|giuong ngu|ghe da|con nghe|cau doi|tren noc|tru cau|bien bao|bien hieu|bang chi duong|bang nhac nho|cay trong|cay canh|bup sen|banner|poster|metro|duong sat)\b/.test(
      text,
    )
  )
    return 0;
  if (
    /\b(?:toan canh|quang canh|mat tien|mat ngoai|mat truoc|cong chinh|ngoai canh|nhin thang|panorama|panoramic|facade|front|overview|exterior|entrance)\b/.test(
      text,
    )
  )
    return 3;
  return /\b(?:chinh dien|chanh dien|nha chinh|cong vao|cong chua|tam quan|ben ngoai|main hall)\b/.test(
    text,
  )
    ? 2
    : 1;
}

function fileStem(title) {
  const stem = title
    .replace(/^File:/, '')
    .replace(/\.[^.]+$/, '')
    .split(/[,(_–—]|\s-\s/)[0]
    .replace(/\s+(?:năm|tháng|at night|in (?:19|20)\d\d)\b.*$/iu, '')
    .trim();
  // Numbered crossings can be separate POIs (Cầu Tân Thuận 1 and 2).
  return fold(stem).startsWith('cau ') ? stem : stem.replace(/\s+\d{1,8}$/, '');
}

export function categoryMatches(pois, links, tree) {
  const index = indexPois(pois);
  const linked = new Set([
    ...links.map((l) => l.key),
    ...pois.filter((p) => p.coord_pileup).map((p) => p.key),
  ]);
  const assigned = new Set(
    links
      .map((l) => l.commons_category)
      .filter(Boolean)
      .map(fold),
  );
  const groups = new Map();
  const direct = new Map();
  for (const { title, categories, files } of tree) {
    const place = title.split(' in ').at(-1);
    if (!ROOTS.includes(title)) continue;
    const province_code = PLACES[place];
    for (const source of [...categories, ...files]) {
      const file = source.startsWith('File:');
      if (file && !suitability(source)) continue;
      const name = file ? fileStem(source) : source.replace(/^Category:/, '');
      if (!file && assigned.has(fold(name))) continue;
      const key = identity(name, province_code);
      const candidates = index.get(key?.id);
      if (candidates?.size !== 1) continue;
      const [[poiKey, proper]] = candidates;
      if (linked.has(poiKey)) continue;
      if (proper !== key.proper && proper !== fold(proper) && key.proper !== fold(key.proper))
        continue;
      const group = file ? direct : groups;
      const category = file ? title.slice('Category:'.length) : name;
      const id = poiKey + ':' + category;
      if (!group.has(id))
        group.set(id, { key: poiKey, province_code, category, evidence: title, titles: [] });
      if (file) group.get(id).titles.push(source);
    }
  }
  return {
    groups: [...groups.values()],
    direct: [...direct.values()].map((row) => ({ ...row, titles: rankedTitles(row.titles) })),
  };
}

export function rankedTitles(titles, site) {
  // Even a site-specific category can contain unrelated photos, e.g. memorabilia or transit.
  const named = (title) => {
    if (!site) return true;
    const text = ' ' + fold(title.replace(/(\p{L})(\d+)(?=\.)/gu, '$1 $2')) + ' ';
    const markers = [site.type, site.english];
    if (site.type === 'chua') markers.push('phap vien', 'pagodo', 'temple');
    if (site.type === 'cong vien') markers.push('parc');
    return (
      text.includes(' ' + fold(site.proper) + ' ') &&
      markers.some((m) => text.includes(' ' + m + ' '))
    );
  };
  return [...new Set(titles)]
    .filter((t) => t.startsWith('File:') && suitability(t) && named(t))
    .sort((a, b) => suitability(b) - suitability(a) || a.length - b.length)
    .slice(0, 5);
}

async function publish(dir, name, value) {
  const target = resolve(dir, name + '.json');
  const tmp = target + '.' + process.pid + '.tmp';
  await writeFile(tmp, JSON.stringify(value));
  await rename(tmp, target);
}

async function members(http, title, root) {
  const pages = await mediawiki(
    http,
    COMMONS_API,
    {
      action: 'query',
      list: 'categorymembers',
      cmtitle: title,
      cmtype: root ? 'subcat|file' : 'file',
      cmlimit: root ? '500' : '80',
    },
    { max: root ? 4 : 10, gapMs: 3300 },
  );
  const entries = pages.flatMap((page) => {
    if (!Array.isArray(page.query?.categorymembers)) throw new Error('Invalid Commons response');
    return page.query.categorymembers.map((m) => m.title);
  });
  return {
    title,
    categories: entries.filter((s) => s.startsWith('Category:')),
    files: entries.filter((s) => s.startsWith('File:')),
    truncated: Boolean(pages.at(-1).continue),
  };
}

export async function runCategories(work, log = console.log) {
  if (!process.env.POI_IMAGES_USER_AGENT?.trim())
    throw new Error('Set POI_IMAGES_USER_AGENT with contact details');
  const dir = resolve(work, 'categories');
  await mkdir(dir, { recursive: true });
  const http = createHttp(resolve(dir, 'cache'), { log });
  const [input, existing] = await Promise.all(
    ['pois', 'links'].map((name) => readFile(resolve(work, name + '.json'), 'utf8')),
  );
  const pois = JSON.parse(input);
  if (
    !Array.isArray(pois) ||
    !pois.length ||
    pois.some((p) => !Object.hasOwn(ALIASES, p.province_code))
  )
    throw new Error('Invalid DSS scope');
  const links = JSON.parse(existing);
  const tree = [];
  for (const title of ROOTS) {
    tree.push(await members(http, title, true));
    log(`Commons regions ${tree.length}/${ROOTS.length}`);
  }
  const { groups, direct } = categoryMatches(pois, links, tree);
  const matches = [];
  const truncated = tree.filter((t) => t.truncated).map((t) => t.title);
  for (const [i, row] of groups.entries()) {
    const result = await members(http, 'Category:' + row.category, false);
    const titles = rankedTitles(result.files, identity(row.category, row.province_code));
    if (titles.length) matches.push({ ...row, titles });
    if (result.truncated) truncated.push(result.title);
    log(`Commons sites ${i + 1}/${groups.length}`);
  }
  const found = new Set(matches.map((r) => r.key));
  const directMatches = direct.filter((row) => !found.has(row.key));
  const all = [...directMatches, ...matches];
  const hash = (raw) => createHash('sha256').update(raw).digest('hex');
  const summary = {
    source: 'Wikimedia Commons categorymembers',
    completedAt: new Date().toISOString(),
    poisSha256: hash(input),
    linksSha256: hash(existing),
    roots: tree.length,
    truncated,
    subcategories: tree.flatMap((r) => r.categories).length,
    parentFiles: tree.flatMap((r) => r.files).length,
    sitesQueried: groups.length,
    groups: matches.length,
    directGroups: directMatches.length,
    uniquePois: new Set(all.map((r) => r.key)).size,
    uniqueTitles: new Set(all.flatMap((r) => r.titles)).size,
    http: http.stats,
  };
  await publish(dir, 'matches', matches);
  await publish(dir, 'direct-matches', directMatches);
  await publish(dir, 'summary', summary);
  return summary;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  if (process.argv.length !== 3)
    throw new Error('Usage: node scripts/poi/images/categories.mjs <run-dir>');
  console.log(await runCategories(process.argv[2]));
}
