// Generate an offline work list. Only a deliberate click navigates to Google.
import { writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fold } from './lib.mjs';
import { readJson } from './discover.mjs';

const region = {
  '01': 'Hà Nội',
  22: 'Quảng Ninh',
  31: 'Hải Phòng',
  46: 'Huế',
  48: 'Đà Nẵng',
  79: 'TP.HCM',
};
export function searchName(name) {
  if (
    typeof name !== 'string' ||
    name.length > 95 ||
    name.length < 4 ||
    /[@<>{}\\]|https?:|www\.|(?:\d[\s./()+-]*){6}|[\u0000-\u001f]/iu.test(name)
  )
    return null;
  const text = fold(name);
  if (
    !/[a-z]/.test(text) ||
    /\b(zalo|hotline|tel|phone|lien he|chung cu|apartment|can ho|my home|so dien thoai|cho thue|mua ban|nha rieng|nha toi|home sweet home)\b/.test(
      text,
    )
  )
    return null;
  if (
    !/\b(cho|museum|park|pagoda|temple|church|cathedral|bridge|monument|island|lake|bay|beach|tomb|palace|mountain|cave|garden|sanctuary|tunnel|citadel|museum|pagoda|market|village|square|landmark|tower|street|zoo|oh|pass|old town|bao tang|cong vien|lang nghe|khu du lich|chua|nha tho|den|dinh|thanh that|thien vien|tinh xa|giao xu|hai dang|dia dao|chua|thap|tuong dai|hoang thanh|di tich|nui|suoi|thac|dao|vinh|bien|rung|cau|song|ho|lang|phu|pho co|hang dong|bai tam|quang truong|vuon|co do|thanh dia|dai noi)\b/.test(
      text,
    )
  )
    return null;
  return name.replaceAll('"', '').trim();
}
export function queueHtml(rows) {
  const json = JSON.stringify(rows).replaceAll('<', '\\u003c');
  return `<!doctype html><html lang="vi"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="referrer" content="no-referrer"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; base-uri 'none'">
<title>Wolfari · Tìm ảnh còn thiếu</title>
<style>body{font:16px/1.5 system-ui;color:#183532;background:#f3f6f2;margin:24px auto;max-width:1050px;padding:0 16px}h1{font-size:28px;margin:12px 0}nav,article{display:flex;flex-wrap:wrap;align-items:center;gap:10px;padding:14px 0;border-bottom:1px solid #d4ded7}nav{position:sticky;top:0;background:#f3f6f2}article div{flex:1;min-width:235px;overflow-wrap:anywhere}small{display:block;color:#526862}input,select,button,a{font:inherit;padding:8px 10px;border-radius:6px;border:1px solid #b8cebf;background:white;color:#155749;text-decoration:none}a:hover,button:hover{background:#def1e7}button{cursor:pointer}footer{margin:24px 0}</style>
<h1>Wolfari · Tìm ảnh còn thiếu</h1>
<p>Kiểm tra tên và tỉnh trước khi bấm tìm. Google chỉ nhận tên địa điểm và vùng. Mở trang gốc để kiểm tra tác giả, giấy phép và đúng góc chụp. Các nhãn cần rà lại chỉ hiện trong danh sách nội bộ.</p>
<nav><select aria-label="Khu vực" id="region"><option value="">Tất cả khu vực</option></select><input aria-label="Tên địa điểm" id="q" type="search" placeholder="Tìm không dấu"><label><input type="checkbox" id="held"> Hiện cả nhãn cần rà</label><span id="count"></span></nav>
<main></main><footer><button id="prev">Trước</button> <span id="page"></span> <button id="next">Tiếp</button></footer>
<script>
const data=${json},find=id=>document.getElementById(id),reg=find('region'),q=find('q'),held=find('held'),prev=find('prev'),next=find('next');
const fold=s=>s.normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replaceAll('đ','d');
for(const name of new Set(data.map(r=>r.region)))reg.add(new Option(name,name));
let page=0;
function render(){
 const v=fold(q.value), rows=data.filter(r=>(!reg.value||r.region===reg.value)&&(held.checked||r.vi)&&fold(r.name+' '+r.key+' '+(r.en||'')).includes(v));
 const main=document.querySelector('main');main.replaceChildren();find('count').textContent=rows.length+' / '+data.length+' mã';
 for(const r of rows.slice(page*50,page*50+50)){
 const card=document.createElement('article'),info=document.createElement('div'),sub=document.createElement('small');
 info.textContent=r.name;sub.textContent=r.region+' · '+r.category+' · '+r.key;info.append(sub);card.append(info);
 if(!r.vi)card.append('Rà nhãn tại máy');
 else for(const [name,label,img] of [[r.vi,'Google',false],[r.vi,'Ảnh',true],[r.en,'Ảnh EN',true]]){
 if(!name)continue;const a=document.createElement('a');a.textContent=label;a.target='_blank';a.rel='noreferrer noopener';const url=new URL('https://www.google.com/search');url.searchParams.set('q','"'+name+'" '+r.region+' Việt Nam');if(img)url.searchParams.set('udm','2');a.href=url.href;card.append(a)}
 main.append(card)}
 prev.disabled=page===0;next.disabled=(page+1)*50>=rows.length;find('page').textContent=(page+1)+' / '+Math.max(1,Math.ceil(rows.length/50));
}
for(const e of [reg,q,held])e.oninput=()=>{page=0;render()};prev.onclick=()=>{page--;render();scrollTo(0,0)};next.onclick=()=>{page++;render();scrollTo(0,0)};render();
</script></html>`;
}
export async function searchQueue(dir, selection) {
  const pois = new Map((await readJson(dir, 'pois.json')).map((p) => [p.key, p]));
  const rows = selection
    .filter((s) => !s.hero)
    .map((s) => ({
      key: s.key,
      name: s.name,
      category: s.category,
      region: region[s.province],
      vi: searchName(s.name),
      en: searchName(pois.get(s.key)?.name_en),
    }));
  await writeFile(resolve(dir, 'search.html'), queueHtml(rows));
  console.log('Missing keys / searchable labels', rows.length, rows.filter((s) => s.vi).length);
}
