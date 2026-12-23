// Standalone local review. No analytics, live image URLs, API keys, or customer data.
import { mkdir, readFile, writeFile, rename, stat } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { root } from '../../config.mjs';
import { readJson, saveJson, sha } from './discover.mjs';
import { fileName } from './rank.mjs';
import { dataForBatch, reviewedBatch } from './local-batch.mjs';
import { searchQueue } from './search-queue.mjs';
import { auditDownloads } from './audit.mjs';
import { regions, scope, total } from './local-scope.mjs';
const sharp = createRequire(resolve(root, 'apps/finance-service/package.json'))('sharp');
const names = {
  '01': 'Hà Nội',
  22: 'Quảng Ninh',
  31: 'Hải Phòng',
  46: 'Huế',
  48: 'Đà Nẵng',
  79: 'TP.HCM',
};
const sources = {
  panoramax: 'Panoramax',
  pexels: 'Pexels',
  flickr: 'Flickr',
  manual: 'Chọn tay',
  wikidata: 'Wikidata',
  wikipedia: 'Wikipedia',
  commons_category: 'Danh mục Commons',
  commons_geo: 'Tọa độ và tên',
  osm_tag: 'Thẻ OSM',
};
const esc = (val) =>
  String(val ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
const number = (n) => n.toLocaleString('vi-VN');
const percent = (a, b) =>
  ((100 * a) / b).toLocaleString('vi-VN', { maximumFractionDigits: 2 }) + '%';

export function mergeExclusions(existing, incoming, accepted) {
  if (!Array.isArray(incoming)) throw Error('Expected an array of exclusions');
  const valid = new Map(accepted.map((r) => [r.key, r.hero.title]));
  const seen = new Set(existing.map((e) => e.key + '|' + e.title));
  const result = [...existing];
  for (const row of incoming) {
    if (!row?.title || valid.get(row.key) !== row.title)
      throw Error('Photo is outside the current review');
    const id = row.key + '|' + row.title;
    if (!seen.has(id)) result.push({ key: row.key, title: row.title, reason: 'review' });
    seen.add(id);
  }
  return result;
}

export async function importExclusions(dir, file) {
  const { accepted } = await reviewedBatch(dir);
  const existing = await readJson(dir, 'exclude.json', []);
  const incoming = JSON.parse(await readFile(resolve(file), 'utf8'));
  const rows = mergeExclusions(existing, incoming, accepted);
  await saveJson(dir, 'exclude.json', rows);
  console.log(
    'New exclusions:',
    rows.length - existing.length,
    'Repeat select and review. Active data unchanged.',
  );
}
export async function review(dir) {
  const { fingerprint } = await dataForBatch(dir);
  const selection = await readJson(dir, 'selection.json');
  const run = await readJson(dir, 'run.json');
  const heroes = selection
    .filter((p) => p.hero)
    .sort((a, b) => a.province.localeCompare(b.province) || a.name.localeCompare(b.name, 'vi'));
  const rejected = await readJson(dir, 'exclude.json', []);
  const audit = await auditDownloads(dir, heroes, fingerprint);
  if (audit.nearPairs.length)
    console.warn('Check visually similar pairs in audit.json:', audit.nearPairs.length);
  const hold = new Set(rejected.map((r) => r.key));
  const missing = selection
    .filter((r) => !r.hero)
    .map((r) => ({
      province: r.province,
      key: r.key,
      name: r.name,
      category: r.category,
      reason: hold.has(r.key) ? 'review' : r.candidates ? 'no_accepted_candidate' : 'no_candidate',
    }));
  await saveJson(dir, 'missing.json', missing);
  await searchQueue(dir, selection);
  await mkdir(resolve(dir, 'preview'), { recursive: true });
  const cards = [];
  const coverage = regions.map((r) => ({
    code: r,
    name: names[r],
    pois: scope[r],
    heroes: heroes.filter((s) => s.province === r).length,
  }));
  for (const [i, s] of heroes.entries()) {
    const h = s.hero;
    const base = 'preview/' + h.sha256;
    const target = resolve(dir, base + '.webp');
    const small = resolve(dir, base + '-sm.webp');
    if (!(await stat(small).catch(() => null)) || !(await stat(target).catch(() => null))) {
      const bytes = await readFile(resolve(dir, 'files', fileName(h.title)));
      if (sha(bytes) !== h.sha256) throw Error('Review photo mismatch');
      await sharp(bytes)
        .rotate()
        .resize({ width: 1280, withoutEnlargement: true })
        .webp({ quality: 80 })
        .toFile(target);
      await sharp(bytes)
        .rotate()
        .resize({ width: 400, withoutEnlargement: true })
        .webp({ quality: 83 })
        .toFile(small);
    }
    const credit =
      esc(h.author ?? 'Không ghi tác giả') +
      ' · ' +
      (h.license_url
        ? '<a href="' +
          esc(h.license_url) +
          '" target="_blank" rel="noreferrer">' +
          esc(h.license.label) +
          '</a>'
        : esc(h.license.label));
    cards.push(
      '<article data-region="' +
        s.province +
        '" data-source="' +
        esc(h.source) +
        '" data-key="' +
        esc(s.key) +
        '" data-title="' +
        esc(h.title) +
        '">' +
        '<button class="photo" aria-label="Xem ảnh ' +
        esc(s.name) +
        '"><img loading="lazy" src="' +
        base +
        '-sm.webp" alt="' +
        esc(s.name) +
        '"></button>' +
        '<div><small>' +
        String(i + 1).padStart(3, '0') +
        ' &nbsp; ' +
        names[s.province] +
        ' · ' +
        esc(sources[h.source]) +
        '</small><h2>' +
        esc(s.name) +
        '</h2>' +
        '<p>' +
        h.pixels.width +
        ' × ' +
        h.pixels.height +
        ' px · Điểm ' +
        h.rankScore.toFixed(3) +
        ' · <a href="' +
        esc(h.page) +
        '" target="_blank" rel="noreferrer">Nguồn ↗</a></p>' +
        '<p>' +
        credit +
        '</p><label><input type="checkbox"> Đề nghị loại ảnh</label></div></article>',
    );
  }
  const html =
    '<!doctype html><html lang="vi"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<meta name="referrer" content="no-referrer"><title>Wolfari · Duyệt ảnh POI</title><style>' +
    '*{box-sizing:border-box}body{margin:0;background:#f5f5ef;color:#16352c;font:15px/1.5 system-ui,sans-serif}header,main,nav{max-width:1550px;margin:auto;padding:24px 4vw}header{padding-top:42px;padding-bottom:8px}header>small{font-weight:750;letter-spacing:.14em}h1{font-size:clamp(30px,4vw,54px);letter-spacing:-.05em;line-height:1.12;margin:.32em 0}p{margin:5px 0}small{font-weight:600;color:#516963}nav{display:flex;flex-wrap:wrap;gap:10px;align-items:center;background:#f5f5eff5;position:sticky;top:0;z-index:1;padding-block:16px;border-bottom:1px solid #d5dcd5}select,input,button{font:inherit;color:inherit}nav input,select,nav button,dialog button{padding:9px 12px;background:white;border:1px solid #bdc8c0;border-radius:8px;max-width:100%}nav button,dialog button{background:#13563f;color:white;cursor:pointer}nav input{flex:1;min-width:155px}main{display:grid;gap:20px;grid-template-columns:repeat(auto-fill,minmax(min(100%,290px),1fr))}article{background:white;border:1px solid #dce2db;border-radius:14px;overflow:hidden}article:has(input:checked){outline:3px solid #b64e33}article div{padding:14px 17px 17px}h2{font-size:19px;line-height:1.3;margin:.35em 0;overflow-wrap:anywhere}article p,label{font-size:13px;color:#4a5d55;overflow-wrap:anywhere}label{display:block;margin-top:12px;cursor:pointer}a{color:#086548}button.photo{border:0;padding:0;cursor:zoom-in;width:100%;display:block;background:#e6eae4}button.photo img{width:100%;aspect-ratio:1.55;object-fit:cover;display:block}dialog{max-width:94vw;max-height:96vh;border:0;border-radius:12px;padding:12px}dialog::backdrop{background:#0a1915dd}dialog img{max-width:88vw;max-height:75vh;display:block;margin-bottom:10px}dialog button{float:right}footer{padding:16px 4vw 40px}#count{font-weight:650}</style></head><body>' +
    '<header><small>WOLFARI &nbsp; / &nbsp; DU LỊCH &nbsp; / &nbsp; ẢNH LOCAL</small><h1>' +
    number(heroes.length) +
    ' địa điểm có ảnh</h1><p>' +
    number(total) +
    ' POI trong sáu vùng · Độ phủ ' +
    percent(heroes.length, total) +
    ' · Chọn ảnh để xem toàn khung.</p><p>Đánh dấu ảnh cần sửa rồi tải danh sách. Thao tác này chỉ tạo tệp trên máy, không thay đổi dữ liệu.</p></header>' +
    '<nav><select aria-label="Vùng" id="reg"><option value="">Cả sáu vùng</option>' +
    coverage
      .map(
        (r) =>
          '<option value="' +
          r.code +
          '">' +
          r.name +
          ' · ' +
          r.heroes +
          '/' +
          number(r.pois) +
          '</option>',
      )
      .join('') +
    '</select>' +
    '<select aria-label="Nguồn" id="src"><option value="">Mọi nguồn</option>' +
    Object.entries(sources)
      .map(([code, name]) => '<option value="' + code + '">' + name + '</option>')
      .join('') +
    '</select><input type="search" id="q" aria-label="Tên địa điểm" placeholder="Tìm theo tên địa điểm"><span id="count"></span><button id="save">Tải danh sách loại (0)</button></nav>' +
    '<main>' +
    cards.join('\n') +
    '</main><dialog><button>Đóng</button><h2></h2><img alt=""><p></p></dialog><footer>Bản xem trước WebP đã đổi kích thước. Ghi công và giấy phép theo từng ảnh. ' +
    esc(run.snapshot) +
    '</footer><script>' +
    'const pick=s=>document.querySelector(s),cards=[...document.querySelectorAll("article")],d=pick("dialog");' +
    'function fold(s){return s.normalize("NFD").replace(/[\\u0300-\\u036f]/g,"").toLowerCase().replaceAll("đ","d")}' +
    'function filter(){let count=0;for(const c of cards){c.hidden=!!((reg.value&&c.dataset.region!==reg.value)||(src.value&&c.dataset.source!==src.value)||!fold(c.querySelector("h2").textContent).includes(fold(q.value)));if(!c.hidden)count++}pick("#count").textContent=count+" ảnh"}' +
    'const reg=pick("#reg"),src=pick("#src"),q=pick("#q"),save=pick("#save");for(const e of [reg,src,q]) e.oninput=filter;filter();' +
    'const bad=()=>cards.filter(c=>c.querySelector("input").checked);for(const c of cards){c.querySelector("button").onclick=()=>{d.querySelector("img").src=c.querySelector("img").src.replace("-sm.webp",".webp");d.querySelector("h2").textContent=c.querySelector("h2").textContent;d.querySelector("p").textContent=c.dataset.title;d.showModal()};c.querySelector("input").onchange=()=>save.textContent="Tải danh sách loại ("+bad().length+")"}' +
    'd.querySelector("button").onclick=()=>d.close();save.onclick=()=>{const entries=bad().map(c=>({key:c.dataset.key,title:c.dataset.title,reason:"review"}));const a=document.createElement("a");a.href=URL.createObjectURL(new Blob([JSON.stringify(entries,null,2)],{type:"application/json"}));a.download="review-exclusions.json";a.click();setTimeout(()=>URL.revokeObjectURL(a.href),5000)};</script></body></html>';
  const temp = resolve(dir, 'review.tmp');
  await writeFile(temp, html);
  await rename(temp, resolve(dir, 'review.html'));
  await saveJson(dir, 'coverage.json', {
    scope: run.snapshot,
    fingerprint,
    html_sha256: sha(html),
    heroes: heroes.length,
    missing: missing.length,
    coverage,
    at: new Date().toISOString(),
  });
  console.table(coverage);
  return heroes;
}
