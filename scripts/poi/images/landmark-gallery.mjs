import { queueHtml, searchName } from './search-queue.mjs';
import { resolve } from 'node:path';
import { writeFile } from 'node:fs/promises';
import { root } from '../../config.mjs';
import { readJson, saveJson } from './discover.mjs';
const next = process.argv.includes('--next');
const dir = resolve(root, '.local/poi/images', next ? 'vn-next' : 'vn-landmarks');
const names =
  'Hà Nội|Cao Bằng|Tuyên Quang|Điện Biên|Lai Châu|Sơn La|Lào Cai|Thái Nguyên|Lạng Sơn|Quảng Ninh|Bắc Ninh|Phú Thọ|Hải Phòng|Hưng Yên|Ninh Bình|Thanh Hóa|Nghệ An|Hà Tĩnh|Quảng Trị|Huế|Đà Nẵng|Quảng Ngãi|Gia Lai|Khánh Hòa|Đắk Lắk|Lâm Đồng|Đồng Nai|TP.HCM|Tây Ninh|Đồng Tháp|Vĩnh Long|An Giang|Cần Thơ|Cà Mau'.split(
    '|',
  );
const rows = await readJson(dir, 'selection.json');
const before = new Map(
  (await readJson(resolve(dir, next ? '../vn-landmarks' : '../dss6-20261222b'), 'selection.json'))
    .filter((s) => s.hero)
    .map((s) => [s.key, s.hero.sha256]),
);
const { counts } = await readJson(dir, 'start.json');
const regions = Object.keys(counts)
  .sort()
  .map((code, i) => {
    const r = rows.filter((s) => s.province === code);
    return {
      code,
      name: names[i],
      total: counts[code],
      heroes: r.length,
      added: r.filter((s) => !before.has(s.key)).length,
      gallery: r.reduce((n, s) => n + s.gallery.length, 0),
      multiple: r.filter((s) => s.gallery.length).length,
    };
  });
if ([...before].some(([key, hash]) => !rows.some((s) => s.key === key && s.hero.sha256 === hash)))
  throw Error('Changed parent');
await saveJson(dir, 'regions.json', regions);
const esc = (s) =>
  String(s ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('"', '&quot;');
const cards = rows
  .sort(
    (a, b) =>
      Number(before.has(a.key)) - Number(before.has(b.key)) || b.gallery.length - a.gallery.length,
  )
  .map((s) => {
    const region = regions.find((r) => r.code === s.province);
    return (
      '<article data-code="' +
      s.province +
      '" data-new="' +
      Number(!before.has(s.key)) +
      '" data-many="' +
      Number(!!s.gallery.length) +
      '" data-golden="' +
      Number(s.kind === 'golden') +
      '"><h2>' +
      esc(s.name) +
      '</h2><small>' +
      region.name +
      ' · ' +
      (before.has(s.key) ? 'Đã có' : 'Mới') +
      ' · ' +
      (1 + s.gallery.length) +
      ' ảnh</small><section>' +
      [s.hero, ...s.gallery]
        .map((h, i) => {
          const path = 'preview/' + h.sha256 + '.webp';
          return (
            '<figure><a href="' +
            path +
            '" target="_blank" rel="noopener"><img loading="lazy" src="' +
            path +
            '" alt="' +
            esc(s.name) +
            '"></a><figcaption>' +
            (i ? 'Góc ' + (i + 1) : 'Đại diện') +
            ' · <a href="' +
            esc(h.page) +
            '" target="_blank" rel="noopener">' +
            esc(h.author || 'Nguồn') +
            '</a> · ' +
            esc(h.license.code) +
            ' · ' +
            Math.min(h.pixels.width, 1280) +
            ' px' +
            '</figcaption></figure>'
          );
        })
        .join('') +
      '</section></article>'
    );
  });
await writeFile(
  resolve(dir, 'index.html'),
  `<!doctype html><html lang="vi"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Wolfari · Địa danh Việt Nam</title>
<style>body{font:16px system-ui;background:#f4f5ef;color:#163e36;margin:0 auto;max-width:1180px;padding:20px}header{position:sticky;top:0;background:#f4f5ef;padding:10px 0;z-index:1}input,select{max-width:100%;font:inherit;padding:8px;margin:3px;border:1px solid #abbfb9;border-radius:6px}section{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(290px,100%),1fr));gap:14px}figure{margin:0;max-width:580px}img{width:100%;height:230px;object-fit:cover;border-radius:9px}figcaption,small{font-size:14px;overflow-wrap:anywhere}article{border-top:1px solid #bbcbc6;margin-top:18px;padding-top:16px}h2{margin:0;font-size:21px}small{display:block;margin:6px 0 12px}a{color:#01695d}</style>
<h1>Địa danh Việt Nam</h1><p>Wolfari · 34 tỉnh, thành · Chọn ảnh để xem toàn khung. Chọn tên tác giả để mở trang nguồn.</p>
<header><input placeholder="Tìm địa danh" type="search"><select aria-label="Tỉnh thành"><option value="">Cả nước</option>${regions.map((r) => '<option value="' + r.code + '">' + r.name + ' (' + r.heroes + ')</option>').join('')}</select><select aria-label="Loại"><option value="">Tất cả</option><option value="new">Mới có ảnh</option><option value="many">Có nhiều ảnh</option><option value="golden">POI golden</option></select> <b></b></header>
${cards.join('')}
<script>const [q,r,t]=document.querySelectorAll('input,select'),fold=s=>s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g,'').replaceAll('đ','d');function filter(){let n=0;for(const a of document.querySelectorAll('article')){a.hidden=!!((r.value&&a.dataset.code!==r.value)||(t.value&&a.dataset[t.value]!=='1')||!fold(a.querySelector('h2').textContent).includes(fold(q.value)));if(!a.hidden)n++}document.querySelector('b').textContent=n+' POI'}document.oninput=filter;filter()</script></html>`,
);
console.table(regions);

const covered = new Set(rows.map((s) => s.key));
const labels = new Map(regions.map((r) => [r.code, r.name]));
const missing = (await readJson(dir, 'catalog.json'))
  .filter((p) => !covered.has(p.key))
  .map((p) => ({
    key: p.key,
    name: p.name_vi,
    category: p.category,
    region: labels.get(p.province_code),
    vi: searchName(p.name_vi),
    en: searchName(p.name_en),
    tier: p.tier,
  }))
  .sort(
    (a, b) =>
      a.tier - b.tier || Number(!!b.vi) - Number(!!a.vi) || a.region.localeCompare(b.region, 'vi'),
  );
await writeFile(resolve(dir, 'search.html'), queueHtml(missing));
console.log('Missing / searchable', missing.length, missing.filter((p) => p.vi).length);
